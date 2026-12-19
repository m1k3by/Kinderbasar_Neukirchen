import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createHash } from 'node:crypto';
import { adminToken, sellerToken } from '../helpers/tokens';

// ─── next/headers mock ────────────────────────────────────────────────────────
const cookiesGetMock = vi.hoisted(() => vi.fn());
vi.mock('next/headers', () => ({
  cookies: vi.fn(() => Promise.resolve({ get: cookiesGetMock })),
}));

// ─── Prisma mock ──────────────────────────────────────────────────────────────
const prismaMock = vi.hoisted(() => ({
  seller: {
    findUnique: vi.fn(),
    update: vi.fn(),
  },
  mailQueue: { create: vi.fn() },
  $transaction: vi.fn(),
}));
vi.mock('@/app/lib/prisma', () => ({ prisma: prismaMock }));

// ─── Mail: über die MailQueue, zugestellt vor der Antwort ─────────────────────
const sendMailMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock('@/app/lib/mail', () => ({ sendMail: sendMailMock }));
const deliverMailMock = vi.hoisted(() => vi.fn().mockResolvedValue(true));
vi.mock('@/app/lib/mailQueue', () => ({ deliverMail: deliverMailMock }));
const afterMock = vi.hoisted(() => vi.fn());
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: afterMock,
}));

import { POST } from '@/app/api/admin/reset-password/route';

function makeRequest(body: object) {
  return {
    json: () => Promise.resolve(body),
  } as any;
}

const max = { sellerId: 1234, firstName: 'Max', lastName: 'Muster', email: 'max@example.com' };

/** Das, was die Route in der einen Transaktion schreibt: Token am Konto und Mail in der Queue. */
function mockWrites() {
  prismaMock.seller.update.mockReturnValue('seller-update');
  prismaMock.mailQueue.create.mockReturnValue('mail-create');
  prismaMock.$transaction.mockResolvedValue([{}, { id: 'mail-1' }]);
}

describe('POST /api/admin/reset-password', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 401 when no token', async () => {
    cookiesGetMock.mockReturnValue(undefined);
    const res = await POST(makeRequest({ sellerId: '1234' }));
    expect(res.status).toBe(401);
  });

  it('returns 401 for invalid token', async () => {
    cookiesGetMock.mockReturnValue({ value: 'garbage' });
    const res = await POST(makeRequest({ sellerId: '1234' }));
    expect(res.status).toBe(401);
  });

  it('returns 403 for non-admin', async () => {
    cookiesGetMock.mockReturnValue({ value: sellerToken(1234) });
    const res = await POST(makeRequest({ sellerId: '1234' }));
    expect(res.status).toBe(403);
  });

  it('returns 400 when sellerId missing', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    const res = await POST(makeRequest({}));
    expect(res.status).toBe(400);
  });

  it('returns 404 when seller not found', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.seller.findUnique.mockResolvedValue(null);
    const res = await POST(makeRequest({ sellerId: '9999' }));
    expect(res.status).toBe(404);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  // Das alte Passwort bleibt gültig, bis der Nutzer über den Link ein neues setzt. Vorher
  // überschrieb die Route das Passwort vor dem Versand; bei SMTP-Störung kannte es niemand.
  it('lässt das Passwort unangetastet und reiht einen Reset-Link ein, Token und Mail in einer Transaktion', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.seller.findUnique.mockResolvedValue(max);
    mockWrites();

    const res = await POST(makeRequest({ sellerId: '1234' }));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      success: true,
      message: 'Link zum Zurücksetzen an max@example.com gesendet. Das bisherige Passwort gilt, bis ein neues gesetzt ist.',
    });
    const update = prismaMock.seller.update.mock.calls[0][0];
    expect(update).toEqual({
      where: { sellerId: 1234 },
      data: { resetToken: expect.stringMatching(/^[0-9a-f]{64}$/), resetTokenExpiry: expect.any(Date) },
    });
    const queued = prismaMock.mailQueue.create.mock.calls[0][0].data;
    expect(queued.to).toBe('max@example.com');
    const mailedToken = queued.html.match(/\/password-reset\/([0-9a-f]{64})/)?.[1];
    expect(update.data.resetToken).toBe(createHash('sha256').update(mailedToken!).digest('hex'));
    expect(prismaMock.$transaction).toHaveBeenCalledWith(['seller-update', 'mail-create']);
    expect(sendMailMock).not.toHaveBeenCalled();
  });

  // Der Link gilt 1 Stunde, die Queue wiederholt einmal am Tag: eine später nachgesendete Mail
  // trüge einen abgelaufenen Link. Der Admin wartet deshalb auf den Versand und sieht, wenn er
  // scheitert.
  it('stellt die Mail vor der Antwort zu', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.seller.findUnique.mockResolvedValue(max);
    mockWrites();

    const res = await POST(makeRequest({ sellerId: '1234' }));

    expect(res.status).toBe(200);
    expect(deliverMailMock).toHaveBeenCalledWith('mail-1');
    expect(afterMock).not.toHaveBeenCalled();
  });

  it('502 mit Klartext, wenn die Mail nicht zugestellt wurde', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.seller.findUnique.mockResolvedValue(max);
    mockWrites();
    deliverMailMock.mockResolvedValueOnce(false);

    const res = await POST(makeRequest({ sellerId: '1234' }));

    expect(res.status).toBe(502);
    expect((await res.json()).error).toBe(
      'Die Mail mit dem Link an max@example.com wurde nicht zugestellt. Das bisherige Passwort gilt weiter. Bitte später erneut auslösen.'
    );
  });

  it('Mailtext enthält kein Passwort, nur den Link', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.seller.findUnique.mockResolvedValue(max);
    mockWrites();

    await POST(makeRequest({ sellerId: '1234' }));

    const html = prismaMock.mailQueue.create.mock.calls[0][0].data.html as string;
    expect(html).not.toMatch(/Neues Passwort:/);
    expect(html).toMatch(/\/password-reset\/[0-9a-f]{64}/);
  });

  it('schreibt nach dem Zurücksetzen eine Audit-Zeile mit der Nummer, ohne Namen und Mail', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.seller.findUnique.mockResolvedValue(max);
    mockWrites();
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await POST(makeRequest({ sellerId: '1234' }));

    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalledWith('[RESET-PASSWORD] Success:', { sellerId: 1234 });
    logSpy.mockRestore();
  });

  it('maskiert Name und Mailadresse im Mail-HTML', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.seller.findUnique.mockResolvedValue({ sellerId: 1234, firstName: '<a href=x>', lastName: 'Muster', email: 'max"<i>@example.com' });
    mockWrites();

    await POST(makeRequest({ sellerId: '1234' }));

    const html = prismaMock.mailQueue.create.mock.calls[0][0].data.html as string;
    expect(html).toContain('Hallo &#60;a href=x&#62; Muster');
    expect(html).not.toContain('<a href=x>');
  });

  it('returns 500 on DB error', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.seller.findUnique.mockRejectedValue(new Error('DB error'));
    const res = await POST(makeRequest({ sellerId: '1234' }));
    expect(res.status).toBe(500);
  });
});
