import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextResponse } from 'next/server';

// ─── Prisma mock ────────────────────────────────────────────────────────────
const prismaMock = vi.hoisted(() => ({
  seller: {
    findUnique: vi.fn(),
  },
}));
vi.mock('@/app/lib/prisma', () => ({ prisma: prismaMock }));

// ─── bcrypt mock ─────────────────────────────────────────────────────────────
const bcryptCompareMock = vi.hoisted(() => vi.fn());
vi.mock('bcrypt', () => ({ default: { compare: bcryptCompareMock } }));

import { POST } from '@/app/api/login/route';
import { verifyToken } from '@/app/lib/auth';

// Die Rechte stehen im Token, nicht im JSON der Antwort. Ein Test, der nur das JSON prüft,
// bliebe grün, wenn ein Verkäufer ein Token mit role 'admin' bekäme.
function sessionOf(res: Awaited<ReturnType<typeof POST>>) {
  const token = res.cookies.get('token')?.value;
  if (!token) throw new Error('Antwort setzt kein token-Cookie');
  const { iat, exp, ...claims } = verifyToken(token) as Record<string, unknown> & { iat: number; exp: number };
  return { claims, lifetimeSeconds: exp - iat };
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
function makeRequest(body: object, ip = '127.0.0.1') {
  return new Request('http://localhost/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify(body),
  });
}

describe('POST /api/login', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    bcryptCompareMock.mockResolvedValue(false);
  });

  it('logs in admin with correct credentials → 200 + role=admin', async () => {
    const req = makeRequest({ email: 'testadmin', password: 'test-admin-pass' });
    const res = await POST(req);
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json).toMatchObject({ success: true, role: 'admin' });
    expect(sessionOf(res)).toEqual({ claims: { role: 'admin' }, lifetimeSeconds: 3 * 24 * 60 * 60 });
  });

  it('admin cookie lives 3 days', async () => {
    const res = await POST(makeRequest({ email: 'testadmin', password: 'test-admin-pass' }));
    expect(res.cookies.get('token')?.maxAge).toBe(3 * 24 * 60 * 60);
  });

  it('seller cookies (token + sellerId) live 3 days', async () => {
    prismaMock.seller.findUnique.mockResolvedValue({ sellerId: 1234, email: 'seller@test.de', password: 'hashed', isEmployee: false, isCashier: false });
    bcryptCompareMock.mockResolvedValue(true);
    const res = await POST(makeRequest({ email: 'seller@test.de', password: 'secret' }));
    expect(res.cookies.get('token')?.maxAge).toBe(3 * 24 * 60 * 60);
    expect(res.cookies.get('sellerId')?.maxAge).toBe(3 * 24 * 60 * 60);
  });

  it('admin login is case-insensitive', async () => {
    const req = makeRequest({ email: 'TESTADMIN', password: 'test-admin-pass' });
    const res = await POST(req);
    expect(res.status).toBe(200);
    expect((await res.json()).role).toBe('admin');
  });

  it('returns 401 for unknown email', async () => {
    prismaMock.seller.findUnique.mockResolvedValue(null);
    const res = await POST(makeRequest({ email: 'nobody@example.com', password: 'pw' }));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Ungültige Anmeldedaten' });
    expect(res.cookies.get('token')).toBeUndefined();
  });

  // Ohne Vergleich antwortet ein unbekanntes Konto um die Dauer eines bcrypt-Laufs schneller
  // und verrät damit, welche Adressen registriert sind.
  it.each([
    ['unbekanntes Konto', null],
    ['Konto ohne Passwort', { sellerId: 1234, email: 'seller@example.com', password: null, isEmployee: false, isCashier: false }],
  ])('%s: genau ein bcrypt-Vergleich gegen einen festen Hash, dann 401', async (_name, seller) => {
    prismaMock.seller.findUnique.mockResolvedValue(seller);

    const res = await POST(makeRequest({ email: 'seller@example.com', password: 'pw' }));

    expect(res.status).toBe(401);
    expect(bcryptCompareMock).toHaveBeenCalledTimes(1);
    expect(bcryptCompareMock).toHaveBeenCalledWith('pw', expect.stringMatching(/^\$2b\$10\$.{53}$/));
  });

  it('trims surrounding whitespace from the email before the lookup', async () => {
    prismaMock.seller.findUnique.mockResolvedValue({ sellerId: 1234, email: 'seller@test.de', password: 'hashed', isEmployee: false, isCashier: false });
    bcryptCompareMock.mockResolvedValue(true);
    const res = await POST(makeRequest({ email: '  Seller@Test.de  ', password: 'pw' }));
    expect(res.status).toBe(200);
    expect(prismaMock.seller.findUnique).toHaveBeenCalledWith({ where: { email: 'seller@test.de' } });
  });

  it('returns 401 when seller has no password set', async () => {
    prismaMock.seller.findUnique.mockResolvedValue({ sellerId: 1001, email: 'a@b.com', password: null, isEmployee: false, isCashier: false });
    const res = await POST(makeRequest({ email: 'a@b.com', password: 'anything' }));
    expect(res.status).toBe(401);
  });

  it('returns 401 for wrong password', async () => {
    prismaMock.seller.findUnique.mockResolvedValue({ sellerId: 1001, email: 'a@b.com', password: 'hashed', isEmployee: false, isCashier: false });
    bcryptCompareMock.mockResolvedValue(false);
    const res = await POST(makeRequest({ email: 'a@b.com', password: 'wrong' }));
    expect(res.status).toBe(401);
    expect(res.cookies.get('token')).toBeUndefined();
  });

  it('Verkäufer mit dem Admin-Passwort bekommt keine Admin-Sitzung', async () => {
    prismaMock.seller.findUnique.mockResolvedValue({ sellerId: 1001, email: 'a@example.com', password: 'hashed', isEmployee: false, isCashier: false });
    bcryptCompareMock.mockResolvedValue(false);
    const res = await POST(makeRequest({ email: 'a@example.com', password: 'test-admin-pass' }));
    expect(res.status).toBe(401);
    expect(res.cookies.get('token')).toBeUndefined();
  });

  it('logs in regular seller → 200 + role=seller + sellerId', async () => {
    prismaMock.seller.findUnique.mockResolvedValue({ sellerId: 1234, email: 'seller@test.de', password: 'hashed', isEmployee: false, isCashier: false });
    bcryptCompareMock.mockResolvedValue(true);
    const res = await POST(makeRequest({ email: 'seller@test.de', password: 'secret' }));
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json).toMatchObject({ success: true, role: 'seller', sellerId: 1234 });
    expect(sessionOf(res)).toEqual({
      claims: { sellerId: 1234, role: 'seller', isEmployee: false, isCashier: false },
      lifetimeSeconds: 3 * 24 * 60 * 60,
    });
    expect(res.cookies.get('sellerId')?.value).toBe('1234');
  });

  it('logs in employee → 200 + role=employee', async () => {
    prismaMock.seller.findUnique.mockResolvedValue({ sellerId: 2000, email: 'emp@test.de', password: 'hashed', isEmployee: true, isCashier: false });
    bcryptCompareMock.mockResolvedValue(true);
    const res = await POST(makeRequest({ email: 'emp@test.de', password: 'secret' }));
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.role).toBe('employee');
    expect(sessionOf(res).claims).toEqual({ sellerId: 2000, role: 'employee', isEmployee: true, isCashier: false });
  });

  it('returns 429 after 30 attempts from same IP', async () => {
    prismaMock.seller.findUnique.mockResolvedValue(null);
    const uniqueIp = `10.0.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}`;
    // Exhaust the 30-attempt window
    for (let i = 0; i < 30; i++) {
      await POST(makeRequest({ email: `user${i}@test.de`, password: 'pw' }, uniqueIp));
    }
    const res = await POST(makeRequest({ email: 'x@test.de', password: 'pw' }, uniqueIp));
    expect(res.status).toBe(429);
  });

  // console.error schreibt in Produktion eine ErrorLog-Zeile. Eine offene Route darf das für
  // kaputte Eingaben nicht tun, sonst füllt jeder anonyme Aufruf die Tabelle.
  describe('kaputter Body', () => {
    function makeRawRequest(body: string, ip = '127.0.0.1') {
      return new Request('http://localhost/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ip },
        body,
      });
    }

    it.each([
      ['kein JSON', '{'],
      ['JSON null', 'null'],
      ['email als Zahl', JSON.stringify({ email: 1, password: 'pw' })],
      ['password als Zahl', JSON.stringify({ email: 'a@example.com', password: 1 })],
    ])('%s → 400 ohne console.error', async (_name, body) => {
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      prismaMock.seller.findUnique.mockResolvedValue({ sellerId: 1001, email: 'a@example.com', password: 'hashed', isEmployee: false, isCashier: false });
      bcryptCompareMock.mockRejectedValue(new Error('data and hash must be strings'));

      const res = await POST(makeRawRequest(body));

      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe('Ungültige Anmeldedaten');
      expect(consoleErrorSpy).not.toHaveBeenCalled();
      consoleErrorSpy.mockRestore();
    });

    it('das Rate-Limit greift vor dem Parsen: 429 auch für einen kaputten Body', async () => {
      prismaMock.seller.findUnique.mockResolvedValue(null);
      const uniqueIp = `10.1.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}`;
      for (let i = 0; i < 30; i++) {
        await POST(makeRequest({ email: `user${i}@example.com`, password: 'pw' }, uniqueIp));
      }

      const res = await POST(makeRawRequest('{', uniqueIp));

      expect(res.status).toBe(429);
    });
  });

  // Der Admin ist ein einziges statisches Passwort. Ein Limit nur je IP lässt es von vielen
  // IPs aus raten; deshalb zusätzlich ein Schlüssel ohne IP und ein Alarm je Fehlversuch.
  describe('Admin-Anmeldung', () => {
    // Frische Modulinstanz: der Speicher des Rate-Limits beginnt leer, Fehlversuche anderer
    // Tests zählen nicht mit.
    async function freshPost() {
      vi.resetModules();
      return (await import('@/app/api/login/route')).POST;
    }

    it('meldet einen Fehlversuch per console.error (Alarm über ErrorLog), Antwort 401', async () => {
      const post = await freshPost();
      prismaMock.seller.findUnique.mockResolvedValue(null);
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      const res = await post(makeRequest({ email: 'testadmin', password: 'falsch' }, '10.9.0.1'));

      expect(res.status).toBe(401);
      expect(res.cookies.get('token')).toBeUndefined();
      expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
      expect(consoleErrorSpy).toHaveBeenCalledWith('POST /api/login admin error:', expect.any(Error), { ip: '10.9.0.1' });
      consoleErrorSpy.mockRestore();
    });

    it('sperrt nach 10 Admin-Fehlversuchen von wechselnden IPs mit 429, auch mit richtigem Passwort', async () => {
      const post = await freshPost();
      prismaMock.seller.findUnique.mockResolvedValue(null);
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      for (let i = 0; i < 10; i++) {
        expect((await post(makeRequest({ email: 'testadmin', password: `falsch${i}` }, `10.8.0.${i}`))).status).toBe(401);
      }

      const res = await post(makeRequest({ email: 'testadmin', password: 'test-admin-pass' }, '10.8.1.1'));

      expect(res.status).toBe(429);
      expect(res.cookies.get('token')).toBeUndefined();
      consoleErrorSpy.mockRestore();
    });

    it('das Admin-Limit sperrt keine Verkäufer-Anmeldung', async () => {
      const post = await freshPost();
      prismaMock.seller.findUnique.mockResolvedValue(null);
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      for (let i = 0; i < 10; i++) {
        await post(makeRequest({ email: 'testadmin', password: 'falsch' }, `10.7.0.${i}`));
      }
      prismaMock.seller.findUnique.mockResolvedValue({ sellerId: 1234, email: 'seller@example.com', password: 'hashed', isEmployee: false, isCashier: false });
      bcryptCompareMock.mockResolvedValue(true);

      const res = await post(makeRequest({ email: 'seller@example.com', password: 'secret' }, '10.7.1.1'));

      expect(res.status).toBe(200);
      consoleErrorSpy.mockRestore();
    });

    it('erfolgreiche Admin-Anmeldungen sperren nicht: 11 in Folge antworten mit 200', async () => {
      const post = await freshPost();

      for (let i = 0; i < 11; i++) {
        expect((await post(makeRequest({ email: 'testadmin', password: 'test-admin-pass' }, '10.6.0.1'))).status).toBe(200);
      }
    });

    it('eine erfolgreiche Anmeldung löscht keine Fehlversuche: 9 falsche, 1 richtige, 1 falsche, dann 429', async () => {
      const post = await freshPost();
      prismaMock.seller.findUnique.mockResolvedValue(null);
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const loginStatus = async (password: string) =>
        (await post(makeRequest({ email: 'testadmin', password }, '10.5.0.1'))).status;
      for (let i = 0; i < 9; i++) {
        expect(await loginStatus('falsch')).toBe(401);
      }

      expect(await loginStatus('test-admin-pass')).toBe(200);
      expect(await loginStatus('falsch')).toBe(401);
      expect(await loginStatus('test-admin-pass')).toBe(429);

      consoleErrorSpy.mockRestore();
    });

    describe('wann ein Versuch auf login:admin gezählt und zurückgegeben wird', () => {
      const adminLoginLimit = { maxRequests: 10, windowMs: 15 * 60 * 1000 };
      const rateLimitMock = vi.fn();
      const refundRateLimitMock = vi.fn();
      const adminKeyCalls = () => rateLimitMock.mock.calls.filter(([key]) => key === 'login:admin');

      beforeEach(() => {
        rateLimitMock.mockResolvedValue(true);
        refundRateLimitMock.mockResolvedValue(undefined);
        vi.doMock('@/app/lib/rateLimit', () => ({ rateLimit: rateLimitMock, refundRateLimit: refundRateLimitMock }));
      });

      afterEach(() => {
        vi.doUnmock('@/app/lib/rateLimit');
        vi.resetModules();
      });

      it('richtiges Admin-Passwort: 200, einmal gezählt, danach zurückgegeben', async () => {
        const post = await freshPost();

        const res = await post(makeRequest({ email: 'testadmin', password: 'test-admin-pass' }));

        expect(res.status).toBe(200);
        expect(adminKeyCalls()).toEqual([['login:admin', adminLoginLimit]]);
        expect(refundRateLimitMock.mock.calls).toEqual([['login:admin', adminLoginLimit]]);
      });

      it('falsches Admin-Passwort: 401, einmal gezählt, nicht zurückgegeben', async () => {
        const post = await freshPost();
        prismaMock.seller.findUnique.mockResolvedValue(null);
        const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

        const res = await post(makeRequest({ email: 'testadmin', password: 'falsch' }));

        expect(res.status).toBe(401);
        expect(adminKeyCalls()).toEqual([['login:admin', adminLoginLimit]]);
        expect(refundRateLimitMock).not.toHaveBeenCalled();
        consoleErrorSpy.mockRestore();
      });

      it('gesperrter Schlüssel: 429 auch mit richtigem Passwort, keine Sitzung, nichts zurückgegeben', async () => {
        const post = await freshPost();
        rateLimitMock.mockImplementation(async (key: string) => key !== 'login:admin');

        const res = await post(makeRequest({ email: 'testadmin', password: 'test-admin-pass' }));

        expect(res.status).toBe(429);
        expect(res.cookies.get('token')).toBeUndefined();
        expect(refundRateLimitMock).not.toHaveBeenCalled();
      });

      it.each([
        ['richtigem', true, 200],
        ['falschem', false, 401],
      ])('Verkäufer-Anmeldung mit %s Passwort berührt den Schlüssel nicht', async (_name, isPasswordValid, status) => {
        const post = await freshPost();
        prismaMock.seller.findUnique.mockResolvedValue({ sellerId: 1234, email: 'seller@example.com', password: 'hashed', isEmployee: false, isCashier: false });
        bcryptCompareMock.mockResolvedValue(isPasswordValid);

        const res = await post(makeRequest({ email: 'seller@example.com', password: 'secret' }));

        expect(res.status).toBe(status);
        expect(adminKeyCalls()).toEqual([]);
        expect(refundRateLimitMock).not.toHaveBeenCalled();
      });
    });
  });

  it('returns 500 on prisma error', async () => {
    prismaMock.seller.findUnique.mockRejectedValue(new Error('DB down'));
    const res = await POST(makeRequest({ email: 'err@test.de', password: 'pw' }));
    expect(res.status).toBe(500);
  });
});
