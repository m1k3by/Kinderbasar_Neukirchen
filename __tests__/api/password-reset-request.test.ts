import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createHash } from 'node:crypto';

// ─── Prisma mock ──────────────────────────────────────────────────────────────
const prismaMock = vi.hoisted(() => ({
  seller: {
    findUnique: vi.fn(),
    update: vi.fn(),
  },
  mailQueue: { create: vi.fn() },
}));
vi.mock('@/app/lib/prisma', () => ({ prisma: prismaMock }));

// ─── MailQueue-Zustellung ─────────────────────────────────────────────────────
// after() führt den Rückruf erst nach der Antwort aus. Der Mock sammelt ihn nur ein: so
// prüft jeder Test, dass die Antwort nicht auf SMTP wartet.
const deliverMailMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock('@/app/lib/mailQueue', () => ({ deliverMail: deliverMailMock }));
const afterMock = vi.hoisted(() => vi.fn());
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: afterMock,
}));

import { POST } from '@/app/api/password-reset/request/route';

function makeRequest(body: object) {
  return new Request('http://localhost/api/password-reset/request', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('POST /api/password-reset/request', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 400 when email is missing', async () => {
    const res = await POST(makeRequest({}));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/E-Mail/i);
  });

  it('returns 200 with ambiguous message for unknown email (anti-enumeration)', async () => {
    prismaMock.seller.findUnique.mockResolvedValue(null);
    const res = await POST(makeRequest({ email: 'ghost@example.com' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ message: 'Falls ein Konto mit dieser E-Mail existiert, wurde ein Reset-Link gesendet.' });
    expect(prismaMock.mailQueue.create).not.toHaveBeenCalled();
    expect(afterMock).not.toHaveBeenCalled();
  });

  it('reiht für ein bekanntes Konto die Mail mit dem gespeicherten Token ein und stellt sie über after() zu', async () => {
    prismaMock.seller.findUnique.mockResolvedValue({
      sellerId: 1234,
      email: 'known@example.com',
      firstName: 'Max',
      lastName: 'Muster',
    });
    prismaMock.seller.update.mockResolvedValue({});
    prismaMock.mailQueue.create.mockResolvedValue({ id: 'mail-1' });

    const now = Date.UTC(2026, 10, 1, 12, 0, 0);
    const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(now);
    const res = await POST(makeRequest({ email: 'known@example.com' }));
    dateNowSpy.mockRestore();

    expect(res.status).toBe(200);
    const { data } = prismaMock.seller.update.mock.calls[0][0];
    expect(prismaMock.seller.update).toHaveBeenCalledWith({
      where: { sellerId: 1234 },
      data: { resetToken: expect.stringMatching(/^[0-9a-f]{64}$/), resetTokenExpiry: new Date(now + 60 * 60 * 1000) },
    });
    const queued = prismaMock.mailQueue.create.mock.calls[0][0].data;
    expect(queued.to).toBe('known@example.com');
    expect(queued.subject).toBe('Passwort zurücksetzen - Kinderbasar Neukirchen');
    // Gespeichert wird nur der SHA-256 des Tokens aus der Mail: wer die Datenbank oder eine
    // Sicherung liest, kann damit kein Passwort setzen.
    const mailedToken = queued.html.match(/\/password-reset\/([0-9a-f]{64})/)?.[1];
    expect(mailedToken).toMatch(/^[0-9a-f]{64}$/);
    expect(data.resetToken).not.toBe(mailedToken);
    expect(data.resetToken).toBe(createHash('sha256').update(mailedToken!).digest('hex'));

    expect(afterMock).toHaveBeenCalledTimes(1);
    expect(deliverMailMock).not.toHaveBeenCalled();
    await afterMock.mock.calls[0][0]();
    expect(deliverMailMock).toHaveBeenCalledWith('mail-1');
  });

  // Bekannte Adressen warteten auf SMTP und antworteten bei einer Störung mit 500 – unbekannte
  // nie. Status und Text der Antwort verrieten damit, ob ein Konto existiert.
  it('bekannte und unbekannte Adresse bekommen dieselbe Antwort, ohne auf SMTP zu warten', async () => {
    prismaMock.seller.findUnique.mockResolvedValueOnce(null);
    const unknown = await POST(makeRequest({ email: 'nobody@example.com' }));

    prismaMock.seller.findUnique.mockResolvedValueOnce({ sellerId: 2000, email: 'fail@example.com', firstName: 'A', lastName: 'B' });
    prismaMock.seller.update.mockResolvedValue({});
    prismaMock.mailQueue.create.mockResolvedValue({ id: 'mail-2' });
    deliverMailMock.mockRejectedValueOnce(new Error('SMTP down'));
    const known = await POST(makeRequest({ email: 'fail@example.com' }));

    expect(unknown.status).toBe(200);
    expect(known.status).toBe(unknown.status);
    expect(await known.json()).toEqual(await unknown.json());
    expect(deliverMailMock).not.toHaveBeenCalled();
  });

  it('maskiert Vor- und Nachnamen im Mail-HTML', async () => {
    prismaMock.seller.findUnique.mockResolvedValue({
      sellerId: 1234,
      email: 'escape@example.com',
      firstName: '<a href=x>',
      lastName: '<b>Muster</b>',
    });
    prismaMock.seller.update.mockResolvedValue({});
    prismaMock.mailQueue.create.mockResolvedValue({ id: 'mail-3' });

    await POST(makeRequest({ email: 'escape@example.com' }));

    const html = prismaMock.mailQueue.create.mock.calls[0][0].data.html as string;
    expect(html).toContain('&#60;a href=x&#62;');
    expect(html).toContain('&#60;b&#62;Muster&#60;/b&#62;');
    expect(html).not.toContain('<a href=x>');
  });

  // console.error schreibt in Produktion eine ErrorLog-Zeile. Eine offene Route darf das für
  // kaputte Eingaben nicht tun, sonst füllt jeder anonyme Aufruf die Tabelle.
  describe('kaputter Body', () => {
    function makeRawRequest(body: string, ip: string) {
      return new Request('http://localhost/api/password-reset/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ip },
        body,
      });
    }

    it.each([
      ['kein JSON', '{'],
      ['JSON null', 'null'],
      ['email als Zahl', JSON.stringify({ email: 1 })],
    ])('%s → 400 ohne console.error', async (_name, body) => {
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      const res = await POST(makeRawRequest(body, '10.2.0.1'));

      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe('E-Mail ist erforderlich');
      expect(consoleErrorSpy).not.toHaveBeenCalled();
      expect(prismaMock.seller.update).not.toHaveBeenCalled();
      consoleErrorSpy.mockRestore();
    });

    it('das IP-Limit greift vor dem Parsen: 429 auch für einen kaputten Body', async () => {
      prismaMock.seller.findUnique.mockResolvedValue(null);
      const ip = '10.2.0.2';
      for (let i = 0; i < 50; i++) {
        await POST(makeRawRequest(JSON.stringify({ email: `user${i}@example.com` }), ip));
      }

      const res = await POST(makeRawRequest('{', ip));

      expect(res.status).toBe(429);
    });
  });

  it('returns 500 on unexpected DB error', async () => {
    prismaMock.seller.findUnique.mockRejectedValue(new Error('DB error'));
    const res = await POST(makeRequest({ email: 'err@test.de' }));
    expect(res.status).toBe(500);
  });
});
