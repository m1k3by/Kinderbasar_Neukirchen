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
    update: vi.fn(),
  },
}));
vi.mock('@/app/lib/prisma', () => ({ prisma: prismaMock }));

import { POST } from '@/app/api/admin/toggle-employee-status/route';

function makeRequest(body: object) {
  return {
    json: () => Promise.resolve(body),
  } as any;
}

describe('POST /api/admin/toggle-employee-status', () => {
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

  it('returns 400 when sellerId is invalid', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    const res = await POST(makeRequest({ sellerId: 'abc', value: true }));
    expect(res.status).toBe(400);
  });

  // Ohne Zielwert schaltete die Route um. Ein Doppelklick auf "Verkäufer" stufte zurück, dann
  // wieder hoch – und das Orga-Kennzeichen war dabei unbemerkt weg.
  it('400 ohne booleschen Zielwert, nichts geschrieben', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    const res = await POST(makeRequest({ sellerId: 1234 }));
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

  it('setzt isEmployee auf true', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.seller.findUnique.mockResolvedValue({ sellerId: 1234, isEmployee: false });
    prismaMock.seller.update.mockResolvedValue({ sellerId: 1234, isEmployee: true });
    const res = await POST(makeRequest({ sellerId: 1234, value: true }));
    expect(res.status).toBe(200);
    expect((await res.json()).isEmployee).toBe(true);
  });

  it('setzt isEmployee auf false', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.seller.findUnique.mockResolvedValue({ sellerId: 1234, isEmployee: true });
    prismaMock.seller.update.mockResolvedValue({ sellerId: 1234, isEmployee: false });
    const res = await POST(makeRequest({ sellerId: 1234, value: false }));
    expect((await res.json()).isEmployee).toBe(false);
  });

  it('zwei gleiche Aufrufe ergeben denselben Zustand: Orga bleibt beim doppelten Hochstufen', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.seller.findUnique.mockResolvedValue({ sellerId: 1234, isEmployee: true, isOrga: true });
    prismaMock.seller.update.mockResolvedValue({ sellerId: 1234, isEmployee: true, isOrga: true });

    await POST(makeRequest({ sellerId: 1234, value: true }));
    await POST(makeRequest({ sellerId: 1234, value: true }));

    expect(prismaMock.seller.update.mock.calls.map((c) => c[0].data)).toEqual([{ isEmployee: true }, { isEmployee: true }]);
  });

  // Orga ist ein Zusatz zum Mitarbeiter (Seller.isOrga). Bliebe das Kennzeichen beim
  // Zurückstufen stehen, hätte ein reiner Verkäufer weiterhin kein Artikellimit und wäre in
  // jedem Basar angemeldet – und zwar unsichtbar, weil die Verkäuferliste den Orga-Schalter
  // nur für Mitarbeiter anzeigt.
  it('entfernt das Orga-Kennzeichen beim Zurückstufen zum Verkäufer', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.seller.findUnique.mockResolvedValue({ sellerId: 1234, isEmployee: true, isOrga: true });
    prismaMock.seller.update.mockResolvedValue({ sellerId: 1234, isEmployee: false, isOrga: false });

    const res = await POST(makeRequest({ sellerId: 1234, value: false }));

    expect(res.status).toBe(200);
    expect(prismaMock.seller.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { isEmployee: false, isOrga: false } })
    );
    expect((await res.json()).message).toContain('Orga');
  });

  // Umgekehrt darf das Hochstufen niemanden nebenbei zur Orga machen – das bleibt ein
  // eigener, bewusster Schritt des Admins.
  it('setzt beim Hochstufen zum Mitarbeiter kein Orga-Kennzeichen', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.seller.findUnique.mockResolvedValue({ sellerId: 1234, isEmployee: false, isOrga: false });
    prismaMock.seller.update.mockResolvedValue({ sellerId: 1234, isEmployee: true, isOrga: false });

    await POST(makeRequest({ sellerId: 1234, value: true }));

    expect(prismaMock.seller.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { isEmployee: true } })
    );
  });

  it('returns 500 on DB error', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.seller.findUnique.mockRejectedValue(new Error('DB error'));
    const res = await POST(makeRequest({ sellerId: 1234, value: true }));
    expect(res.status).toBe(500);
  });
});
