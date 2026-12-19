import { describe, it, expect, vi, beforeEach } from 'vitest';
import { adminToken, sellerToken, cashierToken } from '../helpers/tokens';

// ─── next/headers mock ────────────────────────────────────────────────────────
const cookiesGetMock = vi.hoisted(() => vi.fn());
vi.mock('next/headers', () => ({
  cookies: vi.fn(() => Promise.resolve({ get: cookiesGetMock })),
}));

// ─── Prisma mock ──────────────────────────────────────────────────────────────
const prismaMock = vi.hoisted(() => ({
  basar: { findUnique: vi.fn(), update: vi.fn() },
}));
vi.mock('@/app/lib/prisma', () => ({ prisma: prismaMock }));

import { PATCH } from '@/app/api/basars/[id]/archive/route';

function makeRequest(body: string) {
  return new Request('http://localhost/api/basars/b1/archive', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body,
  });
}
function makeContext(id = 'b1') {
  return { params: Promise.resolve({ id }) };
}

describe('PATCH /api/basars/[id]/archive', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.basar.findUnique.mockResolvedValue({ id: 'b1', isArchived: false });
    prismaMock.basar.update.mockImplementation(async ({ data }) => ({ id: 'b1', ...data }));
  });

  it('returns 401 when no token', async () => {
    cookiesGetMock.mockReturnValue(undefined);
    const res = await PATCH(makeRequest('{"archived":true}'), makeContext());
    expect(res.status).toBe(401);
    expect(prismaMock.basar.update).not.toHaveBeenCalled();
  });

  it.each([
    ['Verkäufer', () => sellerToken(1234)],
    ['Kassierer', () => cashierToken(5555)],
  ])('returns 403 for %s', async (_name, token) => {
    cookiesGetMock.mockReturnValue({ value: token() });
    const res = await PATCH(makeRequest('{"archived":true}'), makeContext());
    expect(res.status).toBe(403);
    expect(prismaMock.basar.update).not.toHaveBeenCalled();
  });

  it('returns 404 for an unknown basar', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.basar.findUnique.mockResolvedValue(null);
    const res = await PATCH(makeRequest('{"archived":true}'), makeContext('missing'));
    expect(res.status).toBe(404);
    expect(prismaMock.basar.update).not.toHaveBeenCalled();
  });

  // Ein kaputter Body darf nicht als "archivieren" gelesen werden: der Basar verschwände
  // dann aus der Liste, ohne dass jemand es wollte.
  it.each([
    ['kein JSON', '{'],
    ['leerer Body', ''],
    ['archived fehlt', '{}'],
    ['archived als String', '{"archived":"true"}'],
    ['JSON null', 'null'],
  ])('%s → 400 und kein Update', async (_name, body) => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });

    const res = await PATCH(makeRequest(body), makeContext());

    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('archived muss true oder false sein');
    expect(prismaMock.basar.update).not.toHaveBeenCalled();
  });

  it.each([true, false])('archived: %s wird so gespeichert', async (archived) => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });

    const res = await PATCH(makeRequest(JSON.stringify({ archived })), makeContext());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ isArchived: archived });
    expect(prismaMock.basar.update).toHaveBeenCalledWith({ where: { id: 'b1' }, data: { isArchived: archived } });
  });
});
