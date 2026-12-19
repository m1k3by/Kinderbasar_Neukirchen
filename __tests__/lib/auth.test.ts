import { describe, it, expect } from 'vitest';
import jwt from 'jsonwebtoken';
import { createToken, verifyToken, SESSION_MAX_AGE_SECONDS, sessionCookieOptions, sellerIdCookieOptions } from '@/app/lib/auth';

const SECRET = process.env.JWT_SECRET!;

describe('sessionCookieOptions / sellerIdCookieOptions', () => {
  it('token: nur der Server liest es, gültig so lange wie das Token', () => {
    expect(sessionCookieOptions()).toEqual({
      httpOnly: true, secure: false, sameSite: 'lax', maxAge: SESSION_MAX_AGE_SECONDS, path: '/',
    });
  });

  it('sellerId: dieselben Optionen, aber im Browser lesbar', () => {
    expect(sellerIdCookieOptions()).toEqual({ ...sessionCookieOptions(), httpOnly: false });
  });

  it('Löschen nimmt dieselben Optionen mit maxAge 0', () => {
    expect(sessionCookieOptions(0)).toEqual({ ...sessionCookieOptions(), maxAge: 0 });
    expect(sellerIdCookieOptions(0)).toEqual({ ...sellerIdCookieOptions(), maxAge: 0 });
  });
});

describe('createToken / verifyToken', () => {
  it('round-trips a simple admin payload', () => {
    const token = createToken({ role: 'admin' });
    const decoded = verifyToken(token) as jwt.JwtPayload;
    expect(decoded.role).toBe('admin');
  });

  it('round-trips sellerId, isEmployee, isCashier', () => {
    const token = createToken({ sellerId: 42, role: 'seller', isCashier: true });
    const decoded = verifyToken(token) as jwt.JwtPayload;
    expect(decoded.sellerId).toBe(42);
    expect(decoded.isCashier).toBe(true);
    expect(decoded.role).toBe('seller');
  });

  it('generated token is valid for exactly 3 days (Basar-Wochenende Fr–So)', () => {
    const token = createToken({ role: 'admin' });
    const decoded = verifyToken(token) as jwt.JwtPayload;
    expect(SESSION_MAX_AGE_SECONDS).toBe(3 * 24 * 60 * 60);
    expect(decoded.exp! - decoded.iat!).toBe(3 * 24 * 60 * 60);
  });

  it('throws JsonWebTokenError for garbage input', () => {
    expect(() => verifyToken('definitely.not.a.jwt')).toThrow(jwt.JsonWebTokenError);
  });

  it('lehnt ein Token mit anderem Algorithmus ab, auch mit dem richtigen Geheimnis', () => {
    const hs512Token = jwt.sign({ role: 'admin' }, SECRET, { algorithm: 'HS512' });
    expect(() => verifyToken(hs512Token)).toThrow(jwt.JsonWebTokenError);
  });

  it('throws JsonWebTokenError for token signed with wrong secret', () => {
    const badToken = jwt.sign({ role: 'admin' }, 'wrong-secret-entirely');
    expect(() => verifyToken(badToken)).toThrow(jwt.JsonWebTokenError);
  });

  it('throws TokenExpiredError for an expired token', async () => {
    const expiredToken = jwt.sign({ role: 'admin' }, SECRET, { expiresIn: 0 });
    // expiresIn: 0 means expired immediately — needs 1ms of real time
    await new Promise(r => setTimeout(r, 50));
    expect(() => verifyToken(expiredToken)).toThrow(jwt.TokenExpiredError);
  });
});
