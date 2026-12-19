import { describe, it, expect, vi, beforeEach } from 'vitest';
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
    delete: vi.fn(),
  },
}));
vi.mock('@/app/lib/prisma', () => ({ prisma: prismaMock }));

import { POST } from '@/app/api/admin/delete-user/route';

function makeRequest(body: object) {
  return {
    json: () => Promise.resolve(body),
  } as any;
}

const noHistory = { basarSellers: 0, sellerArticles: 0, cashierSales: 0, cancelledSales: 0, cakes: 0 };
function sellerWith(counts: Partial<typeof noHistory> = {}) {
  return { sellerId: 1234, firstName: 'Max', lastName: 'Muster', _count: { ...noHistory, ...counts } };
}

describe('POST /api/admin/delete-user', () => {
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
  });

  it('deletes seller and returns success message → 200', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.seller.findUnique.mockResolvedValue(sellerWith());
    prismaMock.seller.delete.mockResolvedValue({});
    const res = await POST(makeRequest({ sellerId: '1234' }));
    expect(res.status).toBe(200);
    expect((await res.json()).message).toContain('Max');
  });

  it('liest die Zahl der abhängigen Daten mit dem Konto', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.seller.findUnique.mockResolvedValue(sellerWith());
    prismaMock.seller.delete.mockResolvedValue({});
    await POST(makeRequest({ sellerId: '1234' }));
    expect(prismaMock.seller.findUnique).toHaveBeenCalledWith({
      where: { sellerId: 1234 },
      include: { _count: { select: { basarSellers: true, sellerArticles: true, cashierSales: true, cancelledSales: true, cakes: true } } },
    });
  });

  // Teilnahmen, Artikel und Archiv verschwänden per Cascade, Kassenbuchungen verlören ihren
  // Kassierer (das Storno-Protokoll läse sich als "Admin"), Kuchen scheiterten am Fremdschlüssel.
  it.each([
    [{ basarSellers: 2 }, '2 Basar-Teilnahmen'],
    [{ sellerArticles: 5 }, '5 Archiv-Artikel'],
    [{ cashierSales: 3 }, '3 Kassenbuchungen'],
    [{ cancelledSales: 1 }, '1 Stornos'],
    [{ cakes: 1 }, '1 Kuchen'],
  ])('409 und nichts gelöscht, wenn das Konto Daten hat: %o', async (counts, part) => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.seller.findUnique.mockResolvedValue(sellerWith(counts));

    const res = await POST(makeRequest({ sellerId: '1234' }));

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: `Benutzer Nr. 1234 kann nicht gelöscht werden, an ihm hängen: ${part}. Diese Daten gehören zu Abrechnung und Kassenprotokoll.`,
    });
    expect(prismaMock.seller.delete).not.toHaveBeenCalled();
  });

  it('nennt im 409 alle Arten abhängiger Daten', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.seller.findUnique.mockResolvedValue(sellerWith({ basarSellers: 1, cashierSales: 4 }));
    const res = await POST(makeRequest({ sellerId: '1234' }));
    expect((await res.json()).error).toContain('1 Basar-Teilnahmen, 4 Kassenbuchungen.');
  });

  it('schreibt nach dem Löschen eine Audit-Zeile mit der Nummer, ohne Namen', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.seller.findUnique.mockResolvedValue(sellerWith());
    prismaMock.seller.delete.mockResolvedValue({});
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await POST(makeRequest({ sellerId: '1234' }));

    expect(prismaMock.seller.delete).toHaveBeenCalledWith({ where: { sellerId: 1234 } });
    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalledWith('[DELETE-USER] Success:', { sellerId: 1234 });
    logSpy.mockRestore();
  });

  it('returns 500 on DB error', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.seller.findUnique.mockResolvedValue(sellerWith());
    prismaMock.seller.delete.mockRejectedValue(new Error('DB error'));
    const res = await POST(makeRequest({ sellerId: '1234' }));
    expect(res.status).toBe(500);
  });

  it('gibt die Datenbankmeldung nicht an den Client, protokolliert aber den Fehler selbst', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.seller.findUnique.mockResolvedValue(sellerWith());
    const dbError = new Error('Foreign key constraint violated on the constraint: `Sale_cashierId_fkey`');
    prismaMock.seller.delete.mockRejectedValue(dbError);
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const res = await POST(makeRequest({ sellerId: '1234' }));

    expect(await res.json()).toEqual({ error: 'Fehler beim Löschen des Benutzers' });
    expect(consoleErrorSpy).toHaveBeenCalledWith('POST /api/admin/delete-user error:', dbError);
    consoleErrorSpy.mockRestore();
  });
});
