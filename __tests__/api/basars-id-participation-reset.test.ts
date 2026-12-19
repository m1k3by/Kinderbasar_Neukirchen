import { describe, it, expect, vi, beforeEach } from 'vitest';
import { adminToken, sellerToken, cashierToken } from '../helpers/tokens';

// ─── next/headers mock ────────────────────────────────────────────────────────
const cookiesGetMock = vi.hoisted(() => vi.fn());
vi.mock('next/headers', () => ({
  cookies: vi.fn(() => Promise.resolve({ get: cookiesGetMock })),
}));

// ─── Prisma mock ──────────────────────────────────────────────────────────────
const prismaMock = vi.hoisted(() => ({
  basar: { findUnique: vi.fn() },
  basarSeller: { updateMany: vi.fn() },
}));
vi.mock('@/app/lib/prisma', () => ({ prisma: prismaMock }));

import { POST } from '@/app/api/basars/[id]/participation/reset/route';

function makeRequest() {
  return new Request('http://localhost/api/basars/b1/participation/reset', { method: 'POST' });
}
function makeContext(id = 'b1') {
  return { params: Promise.resolve({ id }) };
}

describe('POST /api/basars/[id]/participation/reset', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.basar.findUnique.mockResolvedValue({ id: 'b1', status: 'OPEN' });
    prismaMock.basarSeller.updateMany.mockResolvedValue({ count: 2 });
  });

  // Dieselbe Sperre wie beim einzelnen Abmelden: ab ACTIVE lehnt die Kasse Artikel nicht
  // angemeldeter Verkäufer ab, ein Reset nähme sonst allen auf einmal die Teilnahme.
  it.each(['ACTIVE', 'CLOSED'])('409 im Status %s, nichts geschrieben', async (status) => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.basar.findUnique.mockResolvedValue({ id: 'b1', status });
    const res = await POST(makeRequest(), makeContext());
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/nicht mehr möglich/);
    expect(prismaMock.basarSeller.updateMany).not.toHaveBeenCalled();
  });

  it('returns 401 when no token', async () => {
    cookiesGetMock.mockReturnValue(undefined);
    const res = await POST(makeRequest(), makeContext());
    expect(res.status).toBe(401);
    expect(prismaMock.basarSeller.updateMany).not.toHaveBeenCalled();
  });

  it.each([
    ['Verkäufer', () => sellerToken(1234)],
    ['Kassierer', () => cashierToken(5555)],
  ])('returns 403 for %s', async (_name, token) => {
    cookiesGetMock.mockReturnValue({ value: token() });
    const res = await POST(makeRequest(), makeContext());
    expect(res.status).toBe(403);
    expect(prismaMock.basarSeller.updateMany).not.toHaveBeenCalled();
  });

  it('returns 404 and writes nothing for an unknown basar', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.basar.findUnique.mockResolvedValue(null);
    const res = await POST(makeRequest(), makeContext('missing'));
    expect(res.status).toBe(404);
    expect(prismaMock.basarSeller.updateMany).not.toHaveBeenCalled();
  });

  // Nur die aktiven Teilnahmen genau dieses Basars – nicht basarübergreifend.
  it('deactivates the active participations of this basar only', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });

    const res = await POST(makeRequest(), makeContext());

    expect(res.status).toBe(200);
    expect((await res.json()).message).toMatch(/Teilnahme von 2 Verkäufern/);
    expect(prismaMock.basarSeller.updateMany).toHaveBeenCalledWith({
      where: { basarId: 'b1', isActive: true },
      data: { isActive: false },
    });
  });
});
