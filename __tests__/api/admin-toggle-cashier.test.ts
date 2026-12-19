import { describe, it, expect, vi, beforeEach } from 'vitest';
import { adminToken, sellerToken } from '../helpers/tokens';

// ─── next/headers mock ────────────────────────────────────────────────────────
const cookiesGetMock = vi.hoisted(() => vi.fn());
vi.mock('next/headers', () => ({
  cookies: vi.fn(() => Promise.resolve({ get: cookiesGetMock })),
}));

// ─── Prisma mock ──────────────────────────────────────────────────────────────
const prismaMock = vi.hoisted(() => ({
  seller: { findUnique: vi.fn(), update: vi.fn() },
}));
vi.mock('@/app/lib/prisma', () => ({ prisma: prismaMock }));

import { POST } from '@/app/api/admin/toggle-cashier-status/route';

function makeRequest(body: object) {
  return new Request('http://localhost/api/admin/toggle-cashier-status', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('POST /api/admin/toggle-cashier-status', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 401 when no token', async () => {
    cookiesGetMock.mockReturnValue(undefined);
    const res = await POST(makeRequest({ sellerId: 1234, value: true }));
    expect(res.status).toBe(401);
  });

  it('returns 401 for invalid token', async () => {
    cookiesGetMock.mockReturnValue({ value: 'garbage' });
    const res = await POST(makeRequest({ sellerId: 1234, value: true }));
    expect(res.status).toBe(401);
  });

  it('returns 403 for non-admin', async () => {
    cookiesGetMock.mockReturnValue({ value: sellerToken(1234) });
    const res = await POST(makeRequest({ sellerId: 1234, value: true }));
    expect(res.status).toBe(403);
  });

  it('returns 400 when sellerId missing', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    const res = await POST(makeRequest({ value: true }));
    expect(res.status).toBe(400);
  });

  // Ohne Zielwert schaltete die Route um: ein Doppelklick nahm die Änderung zurück.
  it.each([{}, { value: 'true' }, { value: 1 }])('400 ohne booleschen Zielwert, nichts geschrieben: %o', async (extra) => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    const res = await POST(makeRequest({ sellerId: 1234, ...extra }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'value (boolean) ist ein Pflichtfeld' });
    expect(prismaMock.seller.update).not.toHaveBeenCalled();
  });

  it('returns 404 when seller not found', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.seller.findUnique.mockResolvedValue(null);
    const res = await POST(makeRequest({ sellerId: 9999, value: true }));
    expect(res.status).toBe(404);
  });

  it.each([true, false])('setzt isCashier auf den Zielwert %s', async (value) => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.seller.findUnique.mockResolvedValue({ sellerId: 1234, isCashier: !value });
    prismaMock.seller.update.mockResolvedValue({ sellerId: 1234, isCashier: value });
    const res = await POST(makeRequest({ sellerId: 1234, value }));
    expect(res.status).toBe(200);
    expect((await res.json()).isCashier).toBe(value);
    expect(prismaMock.seller.update).toHaveBeenCalledWith({ where: { sellerId: 1234 }, data: { isCashier: value } });
  });

  // middleware.ts lässt /admin/basars nach dem Token durch, die Kassen-API prüft die
  // Datenbank. Ein neues Recht erreicht das Token erst mit der nächsten Anmeldung; bis dahin
  // leitet die Middleware die Person zum Login. Das muss der Admin beim Umschalten erfahren.
  it('sagt beim Aktivieren, dass die Person sich neu anmelden muss', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.seller.findUnique.mockResolvedValue({ sellerId: 1234, isCashier: false });
    prismaMock.seller.update.mockResolvedValue({ sellerId: 1234, isCashier: true });
    const res = await POST(makeRequest({ sellerId: 1234, value: true }));
    expect((await res.json()).message).toMatch(/neu anmelden/);
  });

  it('sagt beim Deaktivieren, dass es sofort wirkt', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.seller.findUnique.mockResolvedValue({ sellerId: 1234, isCashier: true });
    prismaMock.seller.update.mockResolvedValue({ sellerId: 1234, isCashier: false });
    const res = await POST(makeRequest({ sellerId: 1234, value: false }));
    expect((await res.json()).message).toMatch(/sofort/);
  });

  it('zwei gleiche Aufrufe ergeben denselben Zustand (Doppelklick)', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.seller.findUnique
      .mockResolvedValueOnce({ sellerId: 1234, isCashier: false })
      .mockResolvedValueOnce({ sellerId: 1234, isCashier: true });
    prismaMock.seller.update.mockResolvedValue({ sellerId: 1234, isCashier: true });

    await POST(makeRequest({ sellerId: 1234, value: true }));
    await POST(makeRequest({ sellerId: 1234, value: true }));

    expect(prismaMock.seller.update.mock.calls.map((c) => c[0].data)).toEqual([{ isCashier: true }, { isCashier: true }]);
  });

  it('accepts string sellerId', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.seller.findUnique.mockResolvedValue({ sellerId: 1234, isCashier: false });
    prismaMock.seller.update.mockResolvedValue({ sellerId: 1234, isCashier: true });
    const res = await POST(makeRequest({ sellerId: '1234', value: true }));
    expect(res.status).toBe(200);
  });
});
