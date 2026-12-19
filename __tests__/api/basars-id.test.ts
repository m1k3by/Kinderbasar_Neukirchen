import { describe, it, expect, vi, beforeEach } from 'vitest';
import { dec } from '../helpers/decimal';
import { adminToken, sellerToken } from '../helpers/tokens';

// ─── next/headers mock ────────────────────────────────────────────────────────
const cookiesGetMock = vi.hoisted(() => vi.fn());
vi.mock('next/headers', () => ({
  cookies: vi.fn(() => Promise.resolve({ get: cookiesGetMock })),
}));

// ─── Prisma mock ──────────────────────────────────────────────────────────────
const prismaMock = vi.hoisted(() => ({
  basar: { findUnique: vi.fn(), update: vi.fn() },
  basarSeller: { findUnique: vi.fn() },
  // isOrga des Aufrufers – entscheidet mit über myParticipation (app/lib/participation.ts).
  // findMany: Orga ohne Zeile im Basar (Adminzweig). Vorgabe leer, damit Tests, die davon
  // nichts wissen, nicht an einem fehlenden Rückgabewert scheitern.
  seller: { findUnique: vi.fn(), findMany: vi.fn().mockResolvedValue([]) },
  // Testbasar-Prüfung (app/lib/basarAccess.ts): nur bei isTest gefragt.
  basarInvite: { findUnique: vi.fn() },
}));
vi.mock('@/app/lib/prisma', () => ({ prisma: prismaMock }));

import { GET, PUT } from '@/app/api/basars/[id]/route';

function makeContext(id = 'basar-1') {
  return { params: Promise.resolve({ id }) };
}
function makeGetRequest() {
  return new Request('http://localhost/api/basars/basar-1');
}
function makePutRequest(body: object) {
  return new Request('http://localhost/api/basars/basar-1', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

const fakeBasar = { id: 'basar-1', title: 'Basar 2025', status: 'OPEN', eventDate: new Date(), description: null, location: null, maxSellers: 100, maxArticlesPerSeller: 50, commissionPercent: dec(20), entryFee: dec(0), _count: { basarSellers: 2 }, basarSellers: [] };

describe('GET /api/basars/[id]', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 401 when no token', async () => {
    cookiesGetMock.mockReturnValue(undefined);
    const res = await GET(makeGetRequest(), makeContext());
    expect(res.status).toBe(401);
  });

  it('returns 404 when basar not found', async () => {
    cookiesGetMock.mockReturnValue({ value: sellerToken(1234) });
    prismaMock.basar.findUnique.mockResolvedValue(null);
    const res = await GET(makeGetRequest(), makeContext());
    expect(res.status).toBe(404);
  });

  it('returns basar for valid token → 200', async () => {
    cookiesGetMock.mockReturnValue({ value: sellerToken(1234) });
    prismaMock.basar.findUnique.mockResolvedValue(fakeBasar);
    prismaMock.basarSeller.findUnique.mockResolvedValue(null);
    const res = await GET(makeGetRequest(), makeContext());
    expect(res.status).toBe(200);
    expect((await res.json()).title).toBe('Basar 2025');
  });

  // Auch eine ausdrücklich abgemeldete Zeile darf die Orga nicht inaktiv machen – sonst
  // hinge die Teilnahme doch wieder an einem Klick.
  it('meldet für Orga eine aktive Teilnahme trotz inaktiver Zeile', async () => {
    cookiesGetMock.mockReturnValue({ value: sellerToken(1234) });
    prismaMock.basar.findUnique.mockResolvedValue(fakeBasar);
    prismaMock.basarSeller.findUnique.mockResolvedValue({ isActive: false, activatedAt: null });
    prismaMock.seller.findUnique.mockResolvedValue({ isOrga: true });

    const json = await (await GET(makeGetRequest(), makeContext())).json();

    expect(json.myParticipation).toMatchObject({ isActive: true, viaOrga: true });
  });

  it('lässt die Teilnahme ohne Orga unverändert inaktiv', async () => {
    cookiesGetMock.mockReturnValue({ value: sellerToken(1234) });
    prismaMock.basar.findUnique.mockResolvedValue(fakeBasar);
    prismaMock.basarSeller.findUnique.mockResolvedValue({ isActive: false, activatedAt: null });
    prismaMock.seller.findUnique.mockResolvedValue({ isOrga: false });

    const json = await (await GET(makeGetRequest(), makeContext())).json();

    expect(json.myParticipation).toMatchObject({ isActive: false, viaOrga: false });
  });

  // Ein Entwurf trägt Termine, Gebühr und Provision, bevor sie feststehen. Für Nicht-Admins
  // existiert er nicht: dieselbe Antwort wie eine unbekannte Id.
  it('Verkäufer bekommt für einen Basar im Entwurf 404 wie für eine unbekannte Id', async () => {
    cookiesGetMock.mockReturnValue({ value: sellerToken(1234) });
    prismaMock.basar.findUnique.mockResolvedValue({ ...fakeBasar, status: 'DRAFT' });

    const res = await GET(makeGetRequest(), makeContext());

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Basar nicht gefunden' });
  });

  it('Admin bekommt einen Basar im Entwurf', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.basar.findUnique.mockResolvedValue({ ...fakeBasar, status: 'DRAFT' });

    const res = await GET(makeGetRequest(), makeContext());

    expect(res.status).toBe(200);
    expect((await res.json()).status).toBe('DRAFT');
  });

  it('zählt keine Verkäufe mit: kein Leser braucht _count.sales', async () => {
    cookiesGetMock.mockReturnValue({ value: sellerToken(1234) });
    prismaMock.basar.findUnique.mockResolvedValue(fakeBasar);

    await GET(makeGetRequest(), makeContext());

    expect(prismaMock.basar.findUnique.mock.calls[0][0].include._count).toEqual({
      select: { basarSellers: { where: { isActive: true } } },
    });
  });

  it('returns 500 on DB error', async () => {
    cookiesGetMock.mockReturnValue({ value: sellerToken(1234) });
    prismaMock.basar.findUnique.mockRejectedValue(new Error('DB error'));
    const res = await GET(makeGetRequest(), makeContext());
    expect(res.status).toBe(500);
  });
});

describe('PUT /api/basars/[id]', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 401 when no token', async () => {
    cookiesGetMock.mockReturnValue(undefined);
    const res = await PUT(makePutRequest({ title: 'New' }), makeContext());
    expect(res.status).toBe(401);
  });

  it('returns 403 for non-admin', async () => {
    cookiesGetMock.mockReturnValue({ value: sellerToken(1234) });
    const res = await PUT(makePutRequest({ title: 'New' }), makeContext());
    expect(res.status).toBe(403);
  });

  it('returns 404 when basar not found', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.basar.findUnique.mockResolvedValue(null);
    const res = await PUT(makePutRequest({ title: 'New' }), makeContext());
    expect(res.status).toBe(404);
  });

  it('returns 400 when basar is CLOSED', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.basar.findUnique.mockResolvedValue({ ...fakeBasar, status: 'CLOSED' });
    const res = await PUT(makePutRequest({ title: 'New' }), makeContext());
    expect(res.status).toBe(400);
  });

  it('updates basar and returns it → 200', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.basar.findUnique.mockResolvedValue(fakeBasar);
    prismaMock.basar.update.mockResolvedValue({ ...fakeBasar, title: 'Updated' });
    const res = await PUT(makePutRequest({ title: 'Updated' }), makeContext());
    expect(res.status).toBe(200);
    expect((await res.json()).title).toBe('Updated');
  });
});

/**
 * Die Adminantwort enthaelt zwei verschieden grosse Mengen von Verkaeufern, und die
 * Verwechslung war sichtbar: der Reiter zeigte „Verkaeufer (4)", waehrend darunter neun
 * Zeilen standen. `_count.basarSellers` zaehlt nur aktive Teilnahmen (Kapazitaet gegen
 * maxSellers), `basarSellers` liefert *alle* Zeilen inklusive der abgemeldeten.
 *
 * Ein gemocktes Prisma ignoriert `include` vollstaendig – die Antwort im Test beweist
 * darueber nichts. Geprueft werden deshalb die Argumente von findUnique.
 */
describe('GET /api/basars/[id] – aktive Teilnehmer vs. vollstaendige Liste', () => {
  beforeEach(() => vi.clearAllMocks());

  it('zaehlt nur aktive Teilnahmen, liefert die Liste aber ungefiltert', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.basar.findUnique.mockResolvedValue(fakeBasar);

    await GET(makeGetRequest(), makeContext());

    const include = prismaMock.basar.findUnique.mock.calls[0][0].include;
    expect(include._count.select.basarSellers).toEqual({ where: { isActive: true } });
    expect(include.basarSellers.where).toBeUndefined();
  });

  it('liefert Verkaeuferzeilen nur an Admins', async () => {
    cookiesGetMock.mockReturnValue({ value: sellerToken(1234) });
    prismaMock.basar.findUnique.mockResolvedValue(fakeBasar);
    prismaMock.basarSeller.findUnique.mockResolvedValue(null);
    prismaMock.seller.findUnique.mockResolvedValue({ isOrga: false });

    await GET(makeGetRequest(), makeContext());

    const include = prismaMock.basar.findUnique.mock.calls[0][0].include;
    expect(include.basarSellers).toBeUndefined();
    expect(include._count.select.basarSellers).toEqual({ where: { isActive: true } });
  });
});

// Orga gilt in JEDEM Basar als teilnehmend, ohne sich je aktiviert zu haben
// (app/lib/participation.ts). Die BasarSeller-Zeile traegt trotzdem isActive=false – sie
// entsteht beim Anlegen des ersten Artikels, nicht durch eine Aktivierung.
//
// Am 20.09.2026 lieferte der Adminzweig `isActive` roh aus der Zeile aus und waehlte isOrga
// gar nicht erst mit aus. Folge: 10 Orga-Personen standen auf /admin/basars/[id] als
// „inaktiv", waehrend /admin/list dieselben Personen korrekt als „Aktiv (Orga)" zeigte.
describe('GET /api/basars/[id] – Teilnahme in der Adminliste', () => {
  const zeile = (sellerId: number, isActive: boolean, isOrga: boolean) => ({
    id: `bs-${sellerId}`,
    sellerId,
    isActive,
    seller: { sellerId, firstName: 'V', lastName: 'N', email: `${sellerId}@example.com`, isOrga },
    _count: { articles: 0 },
  });

  beforeEach(() => {
    vi.clearAllMocks();
    cookiesGetMock.mockReturnValue({ value: adminToken() });
  });

  it('zeigt Orga als teilnehmend, obwohl die Zeile isActive=false traegt', async () => {
    prismaMock.basar.findUnique.mockResolvedValue({
      ...fakeBasar,
      basarSellers: [zeile(1110, false, true), zeile(1234, false, false), zeile(1500, true, false)],
    });

    const daten = await (await GET(makeGetRequest(), makeContext())).json();
    const [orga, abgemeldet, aktiv] = daten.basarSellers;

    expect(orga).toMatchObject({ sellerId: 1110, isActive: true, viaOrga: true });
    expect(abgemeldet).toMatchObject({ sellerId: 1234, isActive: false, viaOrga: false });
    expect(aktiv).toMatchObject({ sellerId: 1500, isActive: true, viaOrga: false });
  });

  it('liefert die rohe Aktivierung zusätzlich als `activated` – bei Orga weicht sie von isActive ab', async () => {
    prismaMock.basar.findUnique.mockResolvedValue({
      ...fakeBasar,
      basarSellers: [zeile(1110, false, true), zeile(1500, true, false)],
    });

    const daten = await (await GET(makeGetRequest(), makeContext())).json();
    const [orga, aktiv] = daten.basarSellers;

    // `activated` ist die Menge, die gegen maxSellers zählt und hinter der Kachel
    // „aktiv angemeldet" steht. Würde sie aus dem aufgelösten Wert gebildet, wäre die
    // Orga-Person hier true – und der Filter „Aktiv, ohne Artikel" zählte sie mit.
    expect(orga).toMatchObject({ activated: false, isActive: true });
    expect(aktiv).toMatchObject({ activated: true, isActive: true });
  });

  it('waehlt isOrga in der Projektion mit aus', async () => {
    prismaMock.basar.findUnique.mockResolvedValue({ ...fakeBasar, basarSellers: [] });

    await GET(makeGetRequest(), makeContext());

    // Ein gemocktes Prisma ignoriert `select` vollstaendig – ohne Pruefung der *Argumente*
    // wuerde der Test auch dann gruen bleiben, wenn isOrga wieder aus der Abfrage faellt,
    // und genau daran hing der Fehler.
    const include = prismaMock.basar.findUnique.mock.calls[0][0].include;
    expect(include.basarSellers.include.seller.select.isOrga).toBe(true);
  });

  // Gleiche Begruendung wie oben: die Verkaeuferliste zeigt je Zeile MA/VK. Faellt
  // isEmployee aus der Projektion, ist das Feld undefined und jede Zeile stuende als „VK"
  // da – ohne Fehler und ohne Typwarnung, weil ein gemocktes Prisma `select` ignoriert.
  it('waehlt isEmployee in der Projektion mit aus', async () => {
    prismaMock.basar.findUnique.mockResolvedValue({ ...fakeBasar, basarSellers: [] });

    await GET(makeGetRequest(), makeContext());

    const include = prismaMock.basar.findUnique.mock.calls[0][0].include;
    expect(include.basarSellers.include.seller.select.isEmployee).toBe(true);
  });
});

// Orga gilt in jedem Basar als teilnehmend, auch ohne BasarSeller-Zeile – die entsteht erst
// mit Anmeldung oder erstem Artikel. Eine nur aus Zeilen gebaute Liste liess solche Personen
// ganz weg: #1463 stand am 07.10.2026 in /admin/list als „Aktiv (Orga)", fehlte aber auf
// /admin/basars/[id] vollständig.
describe('GET /api/basars/[id] – Orga ohne Zeile als Platzhalter', () => {
  const zeile = (sellerId: number, isActive: boolean, isOrga: boolean, articles = 0) => ({
    id: `bs-${sellerId}`,
    sellerId,
    isActive,
    seller: { sellerId, firstName: 'V', lastName: 'N', email: `${sellerId}@example.com`, isOrga, isEmployee: isOrga },
    _count: { articles },
  });
  const orga = (sellerId: number) => ({
    sellerId, firstName: 'Mirjam', lastName: 'Eisner', email: `${sellerId}@example.com`, isOrga: true, isEmployee: true,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.seller.findMany.mockResolvedValue([]);
  });

  it('nimmt Orga ohne Zeile auf – als teilnehmend, nicht angemeldet, ohne Artikel', async () => {
    prismaMock.basar.findUnique.mockResolvedValue({ ...fakeBasar, basarSellers: [zeile(1040, true, false, 2)] });
    prismaMock.seller.findMany.mockResolvedValue([orga(1463)]);

    const daten = await (await GET(makeGetRequest(), makeContext())).json();
    const platzhalter = daten.basarSellers.find((bs: { sellerId: number }) => bs.sellerId === 1463);

    expect(platzhalter).toMatchObject({
      id: 'orga-1463',
      isActive: true,
      viaOrga: true,
      // Nicht angemeldet: belegt keinen Platz und darf in „Aktiv angemeldet" nicht auftauchen.
      activated: false,
      _count: { articles: 0 },
      seller: { sellerId: 1463, firstName: 'Mirjam', isOrga: true, isEmployee: true },
    });
  });

  it('sortiert Platzhalter nach Nummer zwischen die echten Zeilen', async () => {
    prismaMock.basar.findUnique.mockResolvedValue({
      ...fakeBasar,
      basarSellers: [zeile(1040, true, false), zeile(1500, true, false)],
    });
    prismaMock.seller.findMany.mockResolvedValue([orga(9550), orga(1463)]);

    const daten = await (await GET(makeGetRequest(), makeContext())).json();
    expect(daten.basarSellers.map((bs: { sellerId: number }) => bs.sellerId)).toEqual([1040, 1463, 1500, 9550]);
  });

  it('fragt nur Orga ab, die in *diesem* Basar keine Zeile hat', async () => {
    prismaMock.basar.findUnique.mockResolvedValue({ ...fakeBasar, basarSellers: [] });

    await GET(makeGetRequest(), makeContext());

    // Ein gemocktes Prisma ignoriert `where` vollständig. Ohne `none` stünde jede Orga-Person
    // mit Zeile doppelt in der Liste; ohne basarId darin fehlte, wer in *irgendeinem* Basar
    // eine Zeile hat – also genau der Fall, um den es geht.
    expect(prismaMock.seller.findMany.mock.calls[0][0].where).toEqual({
      isOrga: true,
      basarSellers: { none: { basarId: 'basar-1' } },
    });
  });

  it('lädt für Nicht-Admins keine Platzhalter – dort gibt es gar keine Liste', async () => {
    cookiesGetMock.mockReturnValue({ value: sellerToken(1234) });
    prismaMock.basar.findUnique.mockResolvedValue(fakeBasar);
    prismaMock.basarSeller.findUnique.mockResolvedValue(null);
    prismaMock.seller.findUnique.mockResolvedValue({ isOrga: false });

    await GET(makeGetRequest(), makeContext());

    expect(prismaMock.seller.findMany).not.toHaveBeenCalled();
  });
});

// „Orga ist in jedem Basar dabei" gilt im Testbasar nur für Eingeladene. Sonst stünden alle
// Orga-Leute ungefragt in einem Basar, den sie nicht einmal sehen dürfen – in der Liste und auf
// den Anlieferzetteln.
describe('GET /api/basars/[id] – Orga im Testbasar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.seller.findMany.mockResolvedValue([]);
  });

  it('Testbasar: Orga-Platzhalter nur für eingeladene Orga', async () => {
    prismaMock.basar.findUnique.mockResolvedValue({ ...fakeBasar, isTest: true, basarSellers: [] });
    await GET(makeGetRequest(), makeContext());
    expect(prismaMock.seller.findMany.mock.calls[0][0].where).toEqual({
      isOrga: true,
      basarSellers: { none: { basarId: 'basar-1' } },
      basarInvites: { some: { basarId: 'basar-1' } },
    });
  });

  it('echter Basar: unverändert alle Orga', async () => {
    prismaMock.basar.findUnique.mockResolvedValue({ ...fakeBasar, isTest: false, basarSellers: [] });
    await GET(makeGetRequest(), makeContext());
    expect(prismaMock.seller.findMany.mock.calls[0][0].where).toEqual({
      isOrga: true,
      basarSellers: { none: { basarId: 'basar-1' } },
    });
  });
});

describe('GET /api/basars/[id] – Testbasar für Nicht-Eingeladene', () => {
  it('liefert 404 und keine Daten', async () => {
    vi.clearAllMocks();
    cookiesGetMock.mockReturnValue({ value: sellerToken(1234) });
    prismaMock.basar.findUnique.mockResolvedValue({ ...fakeBasar, isTest: true });
    prismaMock.basarInvite.findUnique.mockResolvedValue(null);

    const res = await GET(makeGetRequest(), makeContext());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Basar nicht gefunden' });
  });
});
