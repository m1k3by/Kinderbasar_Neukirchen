import jwt from 'jsonwebtoken';

const SECRET = process.env.JWT_SECRET!;

export const adminToken = () =>
  jwt.sign({ role: 'admin' }, SECRET, { expiresIn: '1d' });

export const sellerToken = (
  sellerId: number,
  opts?: { isEmployee?: boolean; isCashier?: boolean }
) =>
  jwt.sign(
    {
      sellerId,
      role: opts?.isEmployee ? 'employee' : 'seller',
      isEmployee: opts?.isEmployee ?? false,
      isCashier: opts?.isCashier ?? false,
    },
    SECRET,
    { expiresIn: '1d' }
  );

export const cashierToken = (sellerId: number) =>
  jwt.sign(
    { sellerId, role: 'employee', isEmployee: true, isCashier: true },
    SECRET,
    { expiresIn: '1d' }
  );

/** Gültiges Token, das vor einer Stunde ausgestellt wurde – etwa für den Vorbesitzer einer Nummer. */
export const sellerTokenIssuedHourAgo = (sellerId: number, opts?: { isCashier?: boolean }) =>
  jwt.sign(
    {
      sellerId,
      role: opts?.isCashier ? 'employee' : 'seller',
      isEmployee: opts?.isCashier ?? false,
      isCashier: opts?.isCashier ?? false,
      iat: Math.floor(Date.now() / 1000) - 3600,
    },
    SECRET,
    { expiresIn: '1d' }
  );

/** Anlagezeitpunkt eines Kontos, das lange vor jedem Test-Token existiert. */
export const ACCOUNT_CREATED_AT = new Date('2026-01-01T00:00:00Z');

export const expiredToken = () =>
  jwt.sign({ role: 'seller', sellerId: 1 }, SECRET, { expiresIn: 0 });

export const badToken = () => 'not.a.valid.jwt';
