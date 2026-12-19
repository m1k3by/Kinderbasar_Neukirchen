import { describe, it, expect, vi, beforeEach } from 'vitest';
import { dec } from '../helpers/decimal';
import { adminToken, cashierToken, sellerToken } from '../helpers/tokens';

// ─── next/headers mock ────────────────────────────────────────────────────────
const cookiesGetMock = vi.hoisted(() => vi.fn());
vi.mock('next/headers', () => ({
  cookies: vi.fn(() => Promise.resolve({ get: cookiesGetMock })),
}));

// ─── Prisma mock ──────────────────────────────────────────────────────────────
const prismaMock = vi.hoisted(() => ({
  basar: {
    findMany: vi.fn(),
    count: vi.fn(),
    create: vi.fn(),
  },
  // Die Route liest isOrga des Aufrufers aus der Datenbank, um die Teilnahme aufzulösen
  // (app/lib/participation.ts) – nicht aus dem Token, das den alten Wert behielte.
  seller: { findUnique: vi.fn() },
}));
vi.mock('@/app/lib/prisma', () => ({ prisma: prismaMock }));

import { GET, POST } from '@/app/api/basars/route';

function makeRequest(method: string, body?: object, url = 'http://localhost/api/basars') {
  return new Request(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
}

const fakeBasar = { id: 'basar-1', title: 'Basar 2025', eventDate: new Date().toISOString(), description: null, location: null, maxSellers: 100, maxArticlesPerSeller: 50, commissionPercent: dec(20), entryFee: dec(0), _count: { basarSellers: 5 } };

describe('GET /api/basars', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 401 when no token', async () => {
    cookiesGetMock.mockReturnValue(undefined);
    const res = await GET(makeRequest('GET'));
    expect(res.status).toBe(401);
  });

  it('returns basars list with pagination for valid token → 200', async () => {
    cookiesGetMock.mockReturnValue({ value: sellerToken(1234) });
    prismaMock.basar.findMany.mockResolvedValue([fakeBasar]);
    prismaMock.basar.count.mockResolvedValue(1);

    const res = await GET(makeRequest('GET'));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.basars).toHaveLength(1);
    expect(json.total).toBe(1);
    expect(json.page).toBe(1);
  });

  // Orga gilt in jedem Basar als teilnehmend, auch ohne BasarSeller-Zeile. Ohne diese
  // Auflösung müsste sich die Orga in jedem Basar einzeln aktivieren.
  it('meldet für Orga eine aktive Teilnahme, auch ohne BasarSeller-Zeile', async () => {
    cookiesGetMock.mockReturnValue({ value: sellerToken(1234) });
    prismaMock.basar.findMany.mockResolvedValue([{ ...fakeBasar, basarSellers: [] }]);
    prismaMock.basar.count.mockResolvedValue(1);
    prismaMock.seller.findUnique.mockResolvedValue({ isOrga: true });

    const json = await (await GET(makeRequest('GET'))).json();

    expect(json.basars[0].myParticipation).toEqual({ isActive: true, viaOrga: true });
  });

  it('meldet ohne Orga und ohne Zeile keine Teilnahme', async () => {
    cookiesGetMock.mockReturnValue({ value: sellerToken(1234) });
    prismaMock.basar.findMany.mockResolvedValue([{ ...fakeBasar, basarSellers: [] }]);
    prismaMock.basar.count.mockResolvedValue(1);
    prismaMock.seller.findUnique.mockResolvedValue({ isOrga: false });

    const json = await (await GET(makeRequest('GET'))).json();

    expect(json.basars[0].myParticipation).toBeNull();
  });

  // page=abc ergab skip NaN, limit=-1 ein negatives take: Prisma warf, die Antwort war 500.
  it.each([
    ['page=abc'],
    ['page=0'],
    ['page=1.5'],
    ['limit=abc'],
    ['limit=0'],
    ['limit=-1'],
    ['limit=101'],
    ['limit=12abc'],
  ])('lehnt %s mit 400 ab, ohne die Datenbank zu fragen', async (query) => {
    cookiesGetMock.mockReturnValue({ value: sellerToken(1234) });
    const res = await GET(makeRequest('GET', undefined, `http://localhost/api/basars?${query}`));
    expect(res.status).toBe(400);
    expect(prismaMock.basar.findMany).not.toHaveBeenCalled();
  });

  it('übernimmt gültige page und limit als skip und take', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.basar.findMany.mockResolvedValue([]);
    prismaMock.basar.count.mockResolvedValue(0);
    const res = await GET(makeRequest('GET', undefined, 'http://localhost/api/basars?page=3&limit=100'));
    expect(res.status).toBe(200);
    const args = prismaMock.basar.findMany.mock.calls[0][0];
    expect(args.skip).toBe(200);
    expect(args.take).toBe(100);
  });

  it('returns 500 on DB error', async () => {
    cookiesGetMock.mockReturnValue({ value: sellerToken(1234) });
    prismaMock.basar.findMany.mockRejectedValue(new Error('DB error'));
    prismaMock.basar.count.mockRejectedValue(new Error('DB error'));
    const res = await GET(makeRequest('GET'));
    expect(res.status).toBe(500);
  });
});

describe('POST /api/basars', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 401 when no token', async () => {
    cookiesGetMock.mockReturnValue(undefined);
    const res = await POST(makeRequest('POST', { title: 'Test', eventDate: '2025-06-01' }));
    expect(res.status).toBe(401);
  });

  it('returns 403 for non-admin', async () => {
    cookiesGetMock.mockReturnValue({ value: sellerToken(1234) });
    const res = await POST(makeRequest('POST', { title: 'Test', eventDate: '2025-06-01' }));
    expect(res.status).toBe(403);
  });

  it('returns 400 when title is missing', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    const res = await POST(makeRequest('POST', { description: 'no title' }));
    expect(res.status).toBe(400);
  });

  it('creates basar and returns 201 for admin', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.basar.create.mockResolvedValue({ ...fakeBasar, id: 'basar-new' });
    const res = await POST(makeRequest('POST', { title: 'New Basar', dateFriday: '2025-06-01' }));
    expect(res.status).toBe(201);
    expect((await res.json()).title).toBe('Basar 2025'); // mock returns fakeBasar
  });

  it('returns 500 on DB error', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.basar.create.mockRejectedValue(new Error('DB error'));
    const res = await POST(makeRequest('POST', { title: 'Fail Basar', dateFriday: '2025-06-01' }));
    expect(res.status).toBe(500);
  });
});

// Testbasare nur für Admin und Eingeladene (app/lib/basarAccess.ts). Ein gemocktes Prisma
// ignoriert where – geprüft wird deshalb das Argument, nicht die Antwort.
describe('GET /api/basars – Testbasare', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.basar.findMany.mockResolvedValue([]);
    prismaMock.basar.count.mockResolvedValue(0);
    prismaMock.seller.findUnique.mockResolvedValue({ isOrga: false });
  });

  it('Verkäufer: echte Basare plus Testbasare mit eigener Einladung', async () => {
    cookiesGetMock.mockReturnValue({ value: sellerToken(1046) });
    await GET(makeRequest('GET'));
    const where = prismaMock.basar.findMany.mock.calls[0][0].where;
    expect(where).toEqual({
      isArchived: false,
      status: { not: 'DRAFT' },
      OR: [{ isTest: false }, { invites: { some: { sellerId: 1046 } } }],
    });
    // Die Gesamtzahl muss dieselbe Menge zählen, sonst verrät sie, dass es mehr Basare gibt.
    expect(prismaMock.basar.count.mock.calls[0][0].where).toEqual(where);
  });

  // Ein Entwurf trägt Termine, Gebühr und Provision, bevor sie feststehen. Der Filter lag
  // bisher nur in den Seiten, die Antwort trug die Entwürfe trotzdem.
  it('Kassierer: keine Basare im Entwurf', async () => {
    cookiesGetMock.mockReturnValue({ value: cashierToken(2000) });
    await GET(makeRequest('GET'));
    expect(prismaMock.basar.findMany.mock.calls[0][0].where.status).toEqual({ not: 'DRAFT' });
    expect(prismaMock.basar.count.mock.calls[0][0].where.status).toEqual({ not: 'DRAFT' });
  });

  it('Admin: alle Basare, wie bisher', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    await GET(makeRequest('GET'));
    expect(prismaMock.basar.findMany.mock.calls[0][0].where).toEqual({ isArchived: false });
  });
});
