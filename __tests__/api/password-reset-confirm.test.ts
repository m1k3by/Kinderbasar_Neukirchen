import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createHash } from 'node:crypto';

// ─── Prisma mock ──────────────────────────────────────────────────────────────
const prismaMock = vi.hoisted(() => ({
  seller: {
    findUnique: vi.fn(),
    update: vi.fn(),
  },
}));
vi.mock('@/app/lib/prisma', () => ({ prisma: prismaMock }));

// ─── bcrypt mock ──────────────────────────────────────────────────────────────
const bcryptHashMock = vi.hoisted(() => vi.fn().mockResolvedValue('hashed-new-password'));
vi.mock('bcrypt', () => ({ default: { hash: bcryptHashMock } }));

import { POST } from '@/app/api/password-reset/confirm/route';

function makeRequest(body: object) {
  return new Request('http://localhost/api/password-reset/confirm', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('POST /api/password-reset/confirm', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 400 when token is missing', async () => {
    const res = await POST(makeRequest({ newPassword: 'newpass123' }));
    expect(res.status).toBe(400);
  });

  it('returns 400 when newPassword is missing', async () => {
    const res = await POST(makeRequest({ token: 'abc123' }));
    expect(res.status).toBe(400);
  });

  it('400 für 9 Zeichen – Mindestlänge aus app/lib/password.ts, keine Token-Suche', async () => {
    const res = await POST(makeRequest({ token: 'abc', newPassword: 'a'.repeat(9) }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('Das Passwort muss mindestens 10 Zeichen lang sein');
    expect(prismaMock.seller.findUnique).not.toHaveBeenCalled();
  });

  it('400 für 73 Byte – bcrypt schnitte den Rest still ab', async () => {
    const res = await POST(makeRequest({ token: 'abc', newPassword: 'a'.repeat(73) }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/72 Byte/);
    expect(prismaMock.seller.update).not.toHaveBeenCalled();
  });

  it('returns 400 for unknown token', async () => {
    prismaMock.seller.findUnique.mockResolvedValue(null);
    const res = await POST(makeRequest({ token: 'invalid-token', newPassword: 'validpass1' }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/ungültig|abgelaufen/i);
  });

  it('returns 400 for expired token', async () => {
    prismaMock.seller.findUnique.mockResolvedValue({
      sellerId: 1001,
      resetToken: 'expired-token',
      resetTokenExpiry: new Date(Date.now() - 1000), // already expired
    });
    const res = await POST(makeRequest({ token: 'expired-token', newPassword: 'validpass1' }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/abgelaufen/i);
  });

  it('resets password and clears token on valid request → 200', async () => {
    prismaMock.seller.findUnique.mockResolvedValue({
      sellerId: 1001,
      resetToken: 'valid-token',
      resetTokenExpiry: new Date(Date.now() + 60 * 60 * 1000), // valid for 1h
    });
    prismaMock.seller.update.mockResolvedValue({ sellerId: 1001 });

    const res = await POST(makeRequest({ token: 'valid-token', newPassword: 'validpass1' }));
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.message).toMatch(/zurückgesetzt/i);
    // In der Datenbank steht der SHA-256 des Tokens, gesucht wird deshalb mit dem Hash.
    expect(prismaMock.seller.findUnique).toHaveBeenCalledWith({
      where: { resetToken: createHash('sha256').update('valid-token').digest('hex') },
    });
    expect(prismaMock.seller.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          password: 'hashed-new-password',
          resetToken: null,
          resetTokenExpiry: null,
        }),
      })
    );
  });

  // console.error schreibt in Produktion eine ErrorLog-Zeile. Eine offene Route darf das für
  // kaputte Eingaben nicht tun, sonst füllt jeder anonyme Aufruf die Tabelle.
  describe('kaputter Body und Rate-Limit', () => {
    function makeRawRequest(body: string, ip: string) {
      return new Request('http://localhost/api/password-reset/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ip },
        body,
      });
    }

    it.each([
      ['kein JSON', '{'],
      ['JSON null', 'null'],
      ['token als Objekt', JSON.stringify({ token: { not: 'x' }, newPassword: 'validpass1' })],
      ['newPassword als Zahl', JSON.stringify({ token: 'valid-token', newPassword: 12345678 })],
    ])('%s → 400 ohne console.error und ohne Schreiben', async (_name, body) => {
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      prismaMock.seller.findUnique.mockResolvedValue({
        sellerId: 1001,
        resetToken: 'valid-token',
        resetTokenExpiry: new Date(Date.now() + 60 * 60 * 1000),
      });

      const res = await POST(makeRawRequest(body, '10.3.0.1'));

      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe('Token und neues Passwort sind erforderlich');
      expect(consoleErrorSpy).not.toHaveBeenCalled();
      expect(prismaMock.seller.update).not.toHaveBeenCalled();
      consoleErrorSpy.mockRestore();
    });

    it('begrenzt je IP auf 50 Versuche in 15 Minuten, auch für kaputte Bodys', async () => {
      prismaMock.seller.findUnique.mockResolvedValue(null);
      const ip = '10.3.0.2';
      for (let i = 0; i < 50; i++) {
        const res = await POST(makeRawRequest(JSON.stringify({ token: `guess-${i}`, newPassword: 'validpass1' }), ip));
        expect(res.status).toBe(400);
      }

      const res = await POST(makeRawRequest('{', ip));

      expect(res.status).toBe(429);
      expect((await res.json()).error).toBe('Zu viele Anfragen. Bitte versuchen Sie es später erneut.');
      expect(prismaMock.seller.findUnique).toHaveBeenCalledTimes(50);
    });
  });

  it('returns 500 on unexpected DB error', async () => {
    prismaMock.seller.findUnique.mockRejectedValue(new Error('DB error'));
    const res = await POST(makeRequest({ token: 'any', newPassword: 'validpass1' }));
    expect(res.status).toBe(500);
  });
});
