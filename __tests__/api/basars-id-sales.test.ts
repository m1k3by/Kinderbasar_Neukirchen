import { describe, it, expect, vi, beforeEach } from 'vitest';
import { dec } from '../helpers/decimal';
import { adminToken, sellerToken, cashierToken, sellerTokenIssuedHourAgo } from '../helpers/tokens';

const cookiesGetMock = vi.hoisted(() => vi.fn());
vi.mock('next/headers', () => ({
  cookies: vi.fn(() => Promise.resolve({ get: cookiesGetMock })),
}));

const prismaMock = vi.hoisted(() => ({
  // requireCashier() liest isCashier aus der Datenbank, nicht aus dem Token (app/lib/apiAuth.ts).
  seller: { findUnique: vi.fn().mockResolvedValue({ isCashier: true, createdAt: new Date('2026-01-01T00:00:00Z') }) },
  basar: { findUnique: vi.fn() },
  article: { findMany: vi.fn(), updateManyAndReturn: vi.fn() },
  sale: { findMany: vi.fn(), createManyAndReturn: vi.fn() },
  $transaction: vi.fn(),
}));
vi.mock('@/app/lib/prisma', () => ({ prisma: prismaMock }));

import { POST } from '@/app/api/basars/[id]/sales/route';

function makeContext(id = 'basar-1') {
  return { params: Promise.resolve({ id }) };
}
function makePostRequest(body: object) {
  return new Request('http://localhost/api/basars/basar-1/sales', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

const activeBasar = { id: 'basar-1', status: 'ACTIVE' };
/** Teilnahme des Verkäufers, wie die Auflösungs-Query sie mitliefert. */
function participant(sellerId: number, { isActive = true, isOrga = false } = {}) {
  return { sellerId, isActive, seller: { isOrga } };
}
const availableArticle = { id: 'art-1', status: 'AVAILABLE', price: dec(3.0), qrCode: 'QR1', basarSeller: participant(1001) };

/** Artikel, die die Auflösungs-Query zurückliefert (per qrCode wie per id). */
function mockArticles(articles: object[]) {
  prismaMock.article.findMany.mockResolvedValue(articles);
}

/**
 * Ergebnis des bedingten Updates: genau diese Artikel-IDs waren noch AVAILABLE und wurden
 * auf SOLD umgestellt. Alle übrigen übergebenen Artikel gelten damit als bereits verkauft.
 * createManyAndReturn spiegelt die geschriebenen Zeilen, damit die Argumentprüfung greift.
 */
function mockSold(soldIds: string[], salePrefix = 'sale') {
  prismaMock.article.updateManyAndReturn.mockResolvedValue(soldIds.map((id) => ({ id })));
  prismaMock.sale.createManyAndReturn.mockImplementation(async (args: any) =>
    args.data.map((d: any) => ({ id: `${salePrefix}-${d.articleId}`, articleId: d.articleId }))
  );
}

/** Die tatsächlich in Sale geschriebenen Datensätze (Argumente von createManyAndReturn). */
function writtenSales(): any[] {
  return prismaMock.sale.createManyAndReturn.mock.calls[0]?.[0]?.data ?? [];
}

// Interactive transaction: prisma.$transaction(async (tx) => {...}). The mocked tx client
// reuses the same model mocks as the top-level prismaMock.
function mockTransactionSuccess() {
  prismaMock.$transaction.mockImplementation(async (fn: any) => fn(prismaMock));
}

describe('POST /api/basars/[id]/sales', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTransactionSuccess();
    prismaMock.article.findMany.mockResolvedValue([]);
  });

  it('returns 401 when no token', async () => {
    cookiesGetMock.mockReturnValue(undefined);
    const res = await POST(makePostRequest({ items: [] }), makeContext());
    expect(res.status).toBe(401);
  });

  it('returns 403 for regular seller', async () => {
    prismaMock.seller.findUnique.mockResolvedValueOnce({ isCashier: false });
    cookiesGetMock.mockReturnValue({ value: sellerToken(1234) });
    const res = await POST(makePostRequest({ items: [] }), makeContext());
    expect(res.status).toBe(403);
  });

  it('entzogenes Kassiererrecht gilt sofort: Token sagt Kassierer, Datenbank nicht → 403, nichts gebucht', async () => {
    prismaMock.seller.findUnique.mockResolvedValueOnce({ isCashier: false });
    cookiesGetMock.mockReturnValue({ value: cashierToken(42) });
    const res = await POST(makePostRequest({ items: [{ qrCode: 'QR1' }] }), makeContext());
    expect(res.status).toBe(403);
    expect(prismaMock.seller.findUnique.mock.calls[0][0]).toEqual({ where: { sellerId: 42 }, select: { isCashier: true, createdAt: true } });
    expect(prismaMock.basar.findUnique).not.toHaveBeenCalled();
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  // Nummern werden nach dem Löschen neu vergeben; ist der neue Inhaber Kassierer, darf das
  // Token des gelöschten Vorbesitzers nicht kassieren.
  it('401 für ein Kassierer-Token, das vor dem Anlegen des Kontos ausgestellt wurde – nichts gebucht', async () => {
    prismaMock.seller.findUnique.mockResolvedValueOnce({ isCashier: true, createdAt: new Date() });
    cookiesGetMock.mockReturnValue({ value: sellerTokenIssuedHourAgo(42, { isCashier: true }) });
    const res = await POST(makePostRequest({ items: [{ qrCode: 'QR1' }] }), makeContext());
    expect(res.status).toBe(401);
    expect(prismaMock.basar.findUnique).not.toHaveBeenCalled();
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it('returns 404 when basar not found', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.basar.findUnique.mockResolvedValue(null);
    const res = await POST(makePostRequest({ items: [] }), makeContext());
    expect(res.status).toBe(404);
  });

  it('returns 400 when basar not ACTIVE', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.basar.findUnique.mockResolvedValue({ id: 'basar-1', status: 'OPEN' });
    const res = await POST(makePostRequest({ items: [] }), makeContext());
    expect(res.status).toBe(400);
  });

  it('sells article by articleId → 200, uses conditional updateManyAndReturn', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.basar.findUnique.mockResolvedValue(activeBasar);
    mockArticles([availableArticle]);
    mockSold(['art-1']);
    const res = await POST(makePostRequest({ items: [{ articleId: 'art-1' }] }), makeContext());
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.results[0].success).toBe(true);
    expect(data.results[0].salePrice).toBe(3.0);
    expect(prismaMock.article.updateManyAndReturn).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ['art-1'] }, status: 'AVAILABLE' },
        data: expect.objectContaining({ status: 'SOLD' }),
      })
    );
  });

  // Ohne Preisangabe fällt die Route auf den Artikelpreis zurück. Der kommt aus einer
  // Decimal-Spalte und muss vor dem Schreiben in eine Zahl umgewandelt werden – sonst landet
  // eine Zeichenkette in Sale.salePrice und die Abrechnung summiert später Text statt Beträge.
  // Geprüft wird deshalb der *geschriebene* Wert, nicht nur der in der Antwort.
  it('schreibt den Verkaufspreis als Zahl in die Datenbank, nicht als Decimal', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.basar.findUnique.mockResolvedValue(activeBasar);
    mockArticles([availableArticle]); // price: dec(3.0)
    mockSold(['art-1']);

    await POST(makePostRequest({ items: [{ articleId: 'art-1' }] }), makeContext());

    expect(writtenSales()[0].salePrice).toBe(3.0);
    expect(typeof writtenSales()[0].salePrice).toBe('number');
  });

  it('storno-then-resell: a Sale is written even though a cancelled sale already exists for the article', async () => {
    // The route only cares about the article's current status (AVAILABLE), not about
    // any pre-existing cancelled Sale rows – Sale.articleId is no longer unique.
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.basar.findUnique.mockResolvedValue(activeBasar);
    mockArticles([availableArticle]); // reset to AVAILABLE by storno
    mockSold(['art-1'], 'sale-new');
    const res = await POST(makePostRequest({ items: [{ articleId: 'art-1' }] }), makeContext());
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.results[0].success).toBe(true);
    expect(data.results[0].saleId).toBe('sale-new-art-1');
    expect(writtenSales()).toHaveLength(1);
  });

  it('skips article that is no longer AVAILABLE (concurrent sale / already sold) with error in results', async () => {
    cookiesGetMock.mockReturnValue({ value: cashierToken(5555) });
    prismaMock.basar.findUnique.mockResolvedValue(activeBasar);
    mockArticles([{ ...availableArticle, status: 'SOLD' }]);
    mockSold([]); // conditional update matched nothing
    const res = await POST(makePostRequest({ items: [{ articleId: 'art-1' }] }), makeContext());
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.results[0].error).toMatch(/verkauft/i);
    expect(prismaMock.sale.createManyAndReturn).not.toHaveBeenCalled();
  });

  // Zwei Kassen scannen denselben Artikel: nur eine darf ihn verkaufen. Geprüft wird, dass für
  // den nicht umgestellten Artikel *kein* Sale geschrieben wird – der Statuscode ist bei einem
  // Teilerfolg in beiden Fällen 200.
  it('schreibt in einem gemischten Batch nur für tatsächlich umgestellte Artikel einen Sale', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.basar.findUnique.mockResolvedValue(activeBasar);
    mockArticles([availableArticle, { id: 'art-2', status: 'SOLD', price: dec(5.0), qrCode: 'QR2', basarSeller: participant(1002) }]);
    mockSold(['art-1']); // art-2 war schon weg
    const res = await POST(
      makePostRequest({ items: [{ articleId: 'art-1' }, { articleId: 'art-2' }] }),
      makeContext()
    );
    const data = await res.json();
    expect(data.results[0].success).toBe(true);
    expect(data.results[1].error).toMatch(/verkauft/i);
    expect(writtenSales()).toHaveLength(1);
    expect(writtenSales()[0].articleId).toBe('art-1');
  });

  // Derselbe Artikel zweimal im selben Warenkorb darf nur einmal kassiert werden – sonst
  // stünden zwei Sale-Zeilen für einen physisch einmal verkauften Artikel in der Abrechnung.
  it('kassiert einen doppelt übergebenen Artikel nur einmal', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.basar.findUnique.mockResolvedValue(activeBasar);
    mockArticles([availableArticle]);
    mockSold(['art-1']);
    const res = await POST(makePostRequest({ items: [{ qrCode: 'QR1' }, { qrCode: 'QR1' }] }), makeContext());
    const data = await res.json();
    expect(data.results[0].success).toBe(true);
    expect(data.results[1].error).toMatch(/verkauft/i);
    expect(writtenSales()).toHaveLength(1);
  });

  it('returns error result when article not found', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.basar.findUnique.mockResolvedValue(activeBasar);
    mockArticles([]);
    const res = await POST(makePostRequest({ items: [{ articleId: 'not-found' }] }), makeContext());
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.results[0]).toEqual({ error: 'Artikel nicht gefunden', item: { articleId: 'not-found' } });
  });

  it('looks up article by qrCode, scoped to this basar', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.basar.findUnique.mockResolvedValue(activeBasar);
    mockArticles([availableArticle]);
    mockSold(['art-1']);
    const res = await POST(makePostRequest({ items: [{ qrCode: 'QR1' }] }), makeContext());
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.results[0].success).toBe(true);
    // qrCode ist über Basare hinweg nicht eindeutig – ohne die basarSeller-Einschränkung
    // könnte der Artikel eines fremden Basars kassiert werden.
    expect(prismaMock.article.findMany).toHaveBeenCalledWith({
      where: { qrCode: { in: ['QR1'] }, basarSeller: { basarId: 'basar-1' } },
      include: { basarSeller: { select: { sellerId: true, isActive: true, seller: { select: { isOrga: true } } } } },
    });
  });

  // Teilnahme: BasarSeller.isActive oder Orga (app/lib/participation.ts). Wer nicht angemeldet
  // ist, belegt keinen Platz und hat den AGB nicht zugestimmt – sein Artikel wird nicht gebucht.
  // Die Ablehnung steht je Position in results; der Offline-Sync legt so eine Position zur Prüfung.
  it('bucht den Artikel eines nicht angemeldeten Verkäufers nicht', async () => {
    cookiesGetMock.mockReturnValue({ value: cashierToken(5555) });
    prismaMock.basar.findUnique.mockResolvedValue(activeBasar);
    mockArticles([{ ...availableArticle, basarSeller: participant(1001, { isActive: false }) }]);
    mockSold(['art-1']);

    const res = await POST(makePostRequest({ items: [{ qrCode: 'QR1' }] }), makeContext());

    expect(res.status).toBe(200);
    expect((await res.json()).results[0]).toEqual({
      error: 'Verkäufer 1001 ist für diesen Basar nicht angemeldet',
      articleId: 'art-1',
    });
    expect(prismaMock.article.updateManyAndReturn).not.toHaveBeenCalled();
    expect(prismaMock.sale.createManyAndReturn).not.toHaveBeenCalled();
  });

  it('bucht im gemischten Warenkorb nur die Artikel angemeldeter Verkäufer', async () => {
    cookiesGetMock.mockReturnValue({ value: cashierToken(5555) });
    prismaMock.basar.findUnique.mockResolvedValue(activeBasar);
    mockArticles([
      availableArticle,
      { id: 'art-2', status: 'AVAILABLE', price: dec(5.0), qrCode: 'QR2', basarSeller: participant(1002, { isActive: false }) },
    ]);
    mockSold(['art-1']);

    const res = await POST(makePostRequest({ items: [{ qrCode: 'QR1' }, { qrCode: 'QR2' }] }), makeContext());

    const data = await res.json();
    expect(data.results[0].success).toBe(true);
    expect(data.results[1].error).toBe('Verkäufer 1002 ist für diesen Basar nicht angemeldet');
    expect(prismaMock.article.updateManyAndReturn.mock.calls[0][0].where).toEqual({ id: { in: ['art-1'] }, status: 'AVAILABLE' });
    expect(writtenSales().map((s) => s.articleId)).toEqual(['art-1']);
  });

  it('bucht Artikel von Orga auch ohne eigene Anmeldung', async () => {
    cookiesGetMock.mockReturnValue({ value: cashierToken(5555) });
    prismaMock.basar.findUnique.mockResolvedValue(activeBasar);
    mockArticles([{ ...availableArticle, basarSeller: participant(1001, { isActive: false, isOrga: true }) }]);
    mockSold(['art-1']);

    const res = await POST(makePostRequest({ items: [{ qrCode: 'QR1' }] }), makeContext());

    expect((await res.json()).results[0].success).toBe(true);
    expect(writtenSales().map((s) => s.articleId)).toEqual(['art-1']);
  });

  // Gewählte Regel: nicht ablehnen (Helfer kassieren am Basar auch eigene Artikel, eine Sperre
  // hielte die Kasse auf), aber jede Buchung eines eigenen Artikels als Logzeile kennzeichnen.
  it('kennzeichnet die Buchung eigener Artikel durch den Kassierer mit einer Logzeile, bucht aber', async () => {
    const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    cookiesGetMock.mockReturnValue({ value: cashierToken(1001) });
    prismaMock.basar.findUnique.mockResolvedValue(activeBasar);
    mockArticles([availableArticle, { id: 'art-3', status: 'AVAILABLE', price: dec(4.0), qrCode: 'QR3', basarSeller: participant(2002) }]);
    mockSold(['art-1', 'art-3']);

    const res = await POST(makePostRequest({ items: [{ qrCode: 'QR1' }, { qrCode: 'QR3' }] }), makeContext());

    expect(res.status).toBe(200);
    expect(writtenSales().map((s) => s.articleId)).toEqual(['art-1', 'art-3']);
    expect(consoleLogSpy).toHaveBeenCalledWith('[SALES] Kassierer bucht eigene Artikel:', {
      basarId: 'basar-1', cashierId: 1001, articleIds: ['art-1'],
    });
    consoleLogSpy.mockRestore();
  });

  it('schreibt keine Logzeile, wenn der Kassierer nur fremde Artikel bucht', async () => {
    const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    cookiesGetMock.mockReturnValue({ value: cashierToken(5555) });
    prismaMock.basar.findUnique.mockResolvedValue(activeBasar);
    mockArticles([availableArticle]);
    mockSold(['art-1']);

    await POST(makePostRequest({ items: [{ qrCode: 'QR1' }] }), makeContext());

    expect(consoleLogSpy).not.toHaveBeenCalledWith('[SALES] Kassierer bucht eigene Artikel:', expect.anything());
    consoleLogSpy.mockRestore();
  });

  it('admin checkout creates Sale with cashierId null', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.basar.findUnique.mockResolvedValue(activeBasar);
    mockArticles([availableArticle]);
    mockSold(['art-1']);
    const res = await POST(makePostRequest({ items: [{ articleId: 'art-1' }] }), makeContext());
    expect(res.status).toBe(200);
    expect(writtenSales()[0].cashierId).toBeNull();
  });

  it('cashier checkout creates Sale with cashierId set from token', async () => {
    cookiesGetMock.mockReturnValue({ value: cashierToken(5555) });
    prismaMock.basar.findUnique.mockResolvedValue(activeBasar);
    mockArticles([availableArticle]);
    mockSold(['art-1']);
    const res = await POST(makePostRequest({ items: [{ articleId: 'art-1' }] }), makeContext());
    expect(res.status).toBe(200);
    expect(writtenSales()[0].cashierId).toBe(5555);
  });

  it('persists clientTxId on every written Sale', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.basar.findUnique.mockResolvedValue(activeBasar);
    mockArticles([availableArticle]);
    mockSold(['art-1']);
    await POST(makePostRequest({ items: [{ articleId: 'art-1' }], clientTxId: 'tx-42' }), makeContext());
    expect(writtenSales()[0].clientTxId).toBe('tx-42');
  });

  // Wiederholung desselben Kassiervorgangs (Antwort verloren, Seite neu geladen, Offline-Sync
  // nach einem doch angekommenen Versuch): was dieser Vorgang schon gebucht hat, ist für die
  // Kasse gebucht und kein Fehler. Nur ein Verkauf unter einer anderen clientTxId ist "Bereits verkauft".
  it('zweiter POST mit derselben clientTxId: schon gebuchte Artikel → Erfolg mit der ersten saleId, kein neuer Sale', async () => {
    cookiesGetMock.mockReturnValue({ value: cashierToken(5555) });
    prismaMock.basar.findUnique.mockResolvedValue(activeBasar);
    mockArticles([
      { ...availableArticle, status: 'SOLD' },
      { id: 'art-2', status: 'SOLD', price: dec(5.0), qrCode: 'QR2', basarSeller: participant(1002) },
    ]);
    mockSold([]); // beide schon SOLD
    prismaMock.sale.findMany.mockResolvedValue([{ id: 'sale-first-art-1', articleId: 'art-1', salePrice: dec(3.0) }]);

    const res = await POST(makePostRequest({ items: [{ qrCode: 'QR1' }, { qrCode: 'QR2' }], clientTxId: 'tx-42' }), makeContext());

    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.results[0]).toEqual({ success: true, articleId: 'art-1', saleId: 'sale-first-art-1', salePrice: 3.0 });
    expect(data.results[1]).toEqual({ error: 'Bereits verkauft', articleId: 'art-2' });
    expect(prismaMock.sale.findMany).toHaveBeenCalledWith({
      where: { basarId: 'basar-1', clientTxId: 'tx-42', isCancelled: false, articleId: { in: ['art-1', 'art-2'] } },
      select: { id: true, articleId: true, salePrice: true },
    });
    expect(prismaMock.sale.createManyAndReturn).not.toHaveBeenCalled();
  });

  it('ohne clientTxId wird kein früherer Verkauf gesucht', async () => {
    cookiesGetMock.mockReturnValue({ value: cashierToken(5555) });
    prismaMock.basar.findUnique.mockResolvedValue(activeBasar);
    mockArticles([{ ...availableArticle, status: 'SOLD' }]);
    mockSold([]);

    const res = await POST(makePostRequest({ items: [{ qrCode: 'QR1' }] }), makeContext());

    expect((await res.json()).results[0]).toEqual({ error: 'Bereits verkauft', articleId: 'art-1' });
    expect(prismaMock.sale.findMany).not.toHaveBeenCalled();
  });

  it('sucht keinen früheren Verkauf, wenn alle Artikel neu gebucht wurden', async () => {
    cookiesGetMock.mockReturnValue({ value: cashierToken(5555) });
    prismaMock.basar.findUnique.mockResolvedValue(activeBasar);
    mockArticles([availableArticle]);
    mockSold(['art-1']);

    await POST(makePostRequest({ items: [{ qrCode: 'QR1' }], clientTxId: 'tx-42' }), makeContext());

    expect(prismaMock.sale.findMany).not.toHaveBeenCalled();
  });

  // Den Preis bestimmt das Etikett, nicht die Kasse: ein Kassierer könnte sonst per direktem
  // Aufruf einen Artikel für 0,01 € buchen, und die Abrechnung zahlt aus Sale.salePrice aus.
  it.each([0.01, 0, -1, 1001, 'not-a-number'])('bucht den Artikelpreis, auch wenn der Aufrufer salePrice %p mitschickt', async (sentPrice) => {
    cookiesGetMock.mockReturnValue({ value: cashierToken(5555) });
    prismaMock.basar.findUnique.mockResolvedValue(activeBasar);
    mockArticles([availableArticle]); // price: dec(3.0)
    mockSold(['art-1']);
    const res = await POST(makePostRequest({ items: [{ articleId: 'art-1', salePrice: sentPrice }] }), makeContext());
    const data = await res.json();
    expect(data.results[0].success).toBe(true);
    expect(data.results[0].salePrice).toBe(3.0);
    expect(writtenSales()[0].salePrice).toBe(3.0);
  });

  it('one failing item does not 500 the whole batch', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.basar.findUnique.mockResolvedValue(activeBasar);
    mockArticles([availableArticle]); // 'missing' liefert die Query nicht zurück
    mockSold(['art-1']);
    const res = await POST(
      makePostRequest({ items: [{ articleId: 'art-1' }, { articleId: 'missing' }] }),
      makeContext()
    );
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.results).toHaveLength(2);
    expect(data.results[0].success).toBe(true);
    expect(data.results[1]).toEqual({ error: 'Artikel nicht gefunden', item: { articleId: 'missing' } });
  });

  // Der Warenkorb an der Kasse hat regelmäßig 20+ Artikel. Löst die Route jeden Artikel
  // einzeln auf und schreibt ihn in einer eigenen Transaktion, wächst die Antwortzeit linear
  // bis ins Function-Timeout – die Kasse steht dann mitten im Verkauf. Die Zahl der
  // DB-Aufrufe muss deshalb unabhängig von der Warenkorbgröße sein.
  it('braucht für 25 Artikel genauso viele DB-Aufrufe wie für einen', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.basar.findUnique.mockResolvedValue(activeBasar);
    const many = Array.from({ length: 25 }, (_, i) => ({
      id: `art-${i}`, status: 'AVAILABLE', price: dec(2.0), qrCode: `QR-${i}`, basarSeller: participant(1001),
    }));
    mockArticles(many);
    mockSold(many.map((a) => a.id));
    const res = await POST(makePostRequest({ items: many.map((a) => ({ qrCode: a.qrCode })) }), makeContext());
    expect(res.status).toBe(200);
    expect((await res.json()).results.filter((r: any) => r.success)).toHaveLength(25);
    expect(prismaMock.article.findMany).toHaveBeenCalledTimes(1);
    expect(prismaMock.article.updateManyAndReturn).toHaveBeenCalledTimes(1);
    expect(prismaMock.sale.createManyAndReturn).toHaveBeenCalledTimes(1);
    expect(writtenSales()).toHaveLength(25);
  });

  it('returns 500 on DB error', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    prismaMock.basar.findUnique.mockRejectedValue(new Error('DB'));
    const res = await POST(makePostRequest({ items: [] }), makeContext());
    expect(res.status).toBe(500);
  });
});

// Eine kaputte Form des Bodys ist ein Fehler der Anfrage. Vorher lief sie bis items.filter
// oder body.items und warf: 500, und der Offline-Sync legte den Verkauf als Serverfehler ab.
describe('POST /api/basars/[id]/sales – Form des Bodys', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cookiesGetMock.mockReturnValue({ value: cashierToken(5555) });
    prismaMock.basar.findUnique.mockResolvedValue(activeBasar);
  });

  it.each([
    ['items ist kein Array', { items: 'QR1' }],
    ['items ist ein Objekt', { items: { qrCode: 'QR1' } }],
    ['ein Eintrag ist kein Objekt', { items: ['QR1'] }],
    ['ein Eintrag hat weder qrCode noch articleId als Text', { items: [{ qrCode: 42 }] }],
    ['clientTxId ist kein Text', { items: [{ qrCode: 'QR1' }], clientTxId: 7 }],
    ['soldAt ist kein Text', { items: [{ qrCode: 'QR1' }], soldAt: 1700000000000 }],
    ['soldAt ist kein Zeitpunkt', { items: [{ qrCode: 'QR1' }], soldAt: 'gestern' }],
    ['Body ist null', null],
    ['items fehlt (Einzelform { qrCode })', { qrCode: 'QR1' }],
    ['items fehlt (Einzelform { articleId })', { articleId: 'art-1' }],
  ])('400, wenn %s', async (_case, body) => {
    const res = await POST(new Request('http://localhost/api/basars/basar-1/sales', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }), makeContext());
    expect(res.status).toBe(400);
    expect(prismaMock.article.findMany).not.toHaveBeenCalled();
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it('400 bei Body, der kein JSON ist', async () => {
    const res = await POST(new Request('http://localhost/api/basars/basar-1/sales', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{kaputt',
    }), makeContext());
    expect(res.status).toBe(400);
  });
});

// Ein Offline-Verkauf wird erst beim Sync gebucht. Ohne die Verkaufszeit vom Gerät stünde
// die Sync-Zeit als soldAt auf PDF, Statistik und Bon-Historie. Übernommen wird sie nur,
// wenn sie nicht in der Zukunft und höchstens drei Tage alt ist; sonst gilt die Serverzeit.
describe('POST /api/basars/[id]/sales – Verkaufszeit vom Gerät', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTransactionSuccess();
    cookiesGetMock.mockReturnValue({ value: cashierToken(5555) });
    prismaMock.basar.findUnique.mockResolvedValue(activeBasar);
    mockArticles([availableArticle]);
    mockSold(['art-1']);
  });

  function soldAtWritten() {
    return {
      article: prismaMock.article.updateManyAndReturn.mock.calls[0][0].data.soldAt as Date,
      sale: writtenSales()[0].soldAt as Date,
      syncedAt: writtenSales()[0].syncedAt as Date,
    };
  }

  it('übernimmt eine Verkaufszeit von vor 30 Minuten für Artikel und Verkauf, syncedAt bleibt jetzt', async () => {
    const soldAt = new Date(Date.now() - 30 * 60 * 1000);
    const before = Date.now();
    await POST(makePostRequest({ items: [{ qrCode: 'QR1' }], clientTxId: 'tx-1', soldAt: soldAt.toISOString() }), makeContext());
    const written = soldAtWritten();
    expect(written.article.getTime()).toBe(soldAt.getTime());
    expect(written.sale.getTime()).toBe(soldAt.getTime());
    expect(written.syncedAt.getTime()).toBeGreaterThanOrEqual(before);
  });

  it.each([
    ['in der Zukunft', 60 * 60 * 1000],
    ['älter als drei Tage', -(3 * 24 + 1) * 60 * 60 * 1000],
  ])('nimmt die Serverzeit, wenn die Verkaufszeit %s liegt', async (_case, offsetMs) => {
    const before = Date.now();
    await POST(makePostRequest({ items: [{ qrCode: 'QR1' }], soldAt: new Date(Date.now() + offsetMs).toISOString() }), makeContext());
    const after = Date.now();
    const written = soldAtWritten();
    expect(written.article.getTime()).toBeGreaterThanOrEqual(before);
    expect(written.article.getTime()).toBeLessThanOrEqual(after);
    expect(written.sale.getTime()).toBe(written.article.getTime());
  });

  it('ohne Verkaufszeit (Live-Kasse): Serverzeit für Artikel und Verkauf', async () => {
    const before = Date.now();
    await POST(makePostRequest({ items: [{ qrCode: 'QR1' }] }), makeContext());
    const written = soldAtWritten();
    expect(written.article.getTime()).toBeGreaterThanOrEqual(before);
    expect(written.sale.getTime()).toBe(written.article.getTime());
  });
});

// Per ID nur Artikel *dieses* Basars. Vorher fand die Route jeden Artikel mit der ID – zusammen
// mit dem Online-Scan, der in jedem aktiven Basar suchte, verkaufte die Kasse so einen Artikel
// aus einem anderen gleichzeitig aktiven Basar (Testbasar neben dem echten).
describe('POST /api/basars/[id]/sales – nur Artikel dieses Basars', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cookiesGetMock.mockReturnValue({ value: cashierToken(2000) });
    prismaMock.basar.findUnique.mockResolvedValue(activeBasar);
  });

  it('sucht Artikel per ID nur in diesem Basar', async () => {
    mockArticles([]);
    await POST(makePostRequest({ items: [{ articleId: 'art-aus-anderem-basar' }] }), makeContext());

    // Ein gemocktes Prisma ignoriert where – geprüft wird deshalb das Argument.
    const calls = prismaMock.article.findMany.mock.calls as [{ where: { id?: unknown } }][];
    const perId = calls.find(c => c[0].where.id);
    expect(perId?.[0].where).toEqual({ id: { in: ['art-aus-anderem-basar'] }, basarSeller: { basarId: 'basar-1' } });
  });

  it('verkauft einen Artikel, den es in diesem Basar nicht gibt, nicht', async () => {
    mockArticles([]); // so antwortet die Datenbank mit dem Basar-Filter auf eine fremde ID
    const res = await POST(makePostRequest({ items: [{ articleId: 'art-aus-anderem-basar' }] }), makeContext());
    const data = await res.json();

    expect(data.results[0].error).toBe('Artikel nicht gefunden');
    expect(prismaMock.article.updateManyAndReturn).not.toHaveBeenCalled();
  });
});
