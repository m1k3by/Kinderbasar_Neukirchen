import { NextResponse } from 'next/server';
import { prisma } from '../../../../lib/prisma';
import { requireCashier } from '../../../../lib/apiAuth';
import { requireBasarAccess } from '../../../../lib/basarAccess';
import { isParticipating } from '../../../../lib/participation';

type SaleItem = { articleId?: string; qrCode?: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSaleItem(value: unknown): value is SaleItem {
  if (!isRecord(value)) return false;
  if (value.qrCode !== undefined && typeof value.qrCode !== 'string') return false;
  if (value.articleId !== undefined && typeof value.articleId !== 'string') return false;
  return true;
}

/** null when the body does not have the documented shape. */
function parseSaleRequest(
  body: unknown
): { items: SaleItem[]; clientTxId: string | undefined; requestedSoldAt: Date | undefined } | null {
  if (!isRecord(body)) return null;
  if (body.clientTxId !== undefined && typeof body.clientTxId !== 'string') return null;
  let requestedSoldAt: Date | undefined;
  if (body.soldAt !== undefined) {
    if (typeof body.soldAt !== 'string') return null;
    requestedSoldAt = new Date(body.soldAt);
    if (isNaN(requestedSoldAt.getTime())) return null;
  }
  const { items } = body;
  if (!Array.isArray(items) || !items.every(isSaleItem)) return null;
  return { items, clientTxId: body.clientTxId, requestedSoldAt };
}

/** A basar runs Friday to Sunday: an offline sale is synced within that weekend. */
const MAX_OFFLINE_SALE_AGE_MS = 3 * 24 * 60 * 60 * 1000;

/**
 * Sale time sent by the offline sync (the time the cash was taken), else the server time.
 * A device clock cannot put a sale in the future or more than MAX_OFFLINE_SALE_AGE_MS back.
 */
function resolveSoldAt(requestedSoldAt: Date | undefined, now: Date): Date {
  if (!requestedSoldAt) return now;
  if (requestedSoldAt > now) return now;
  if (now.getTime() - requestedSoldAt.getTime() > MAX_OFFLINE_SALE_AGE_MS) return now;
  return requestedSoldAt;
}

// POST /api/basars/:id/sales – kassiere einen oder mehrere Artikel
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const authResult = await requireCashier();
    if (authResult.response) return authResult.response;
    const { auth } = authResult;

    const cashierId: number | null = auth.sellerId ?? null;
    const { id: basarId } = await params;
    // Testbasar: nur Admin und Eingeladene, sonst 404 (app/lib/basarAccess.ts).
    const denied = await requireBasarAccess(authResult.auth, basarId);
    if (denied) return denied;

    const basar = await prisma.basar.findUnique({ where: { id: basarId } });
    if (!basar) return NextResponse.json({ error: 'Basar nicht gefunden' }, { status: 404 });
    if (basar.status !== 'ACTIVE') {
      return NextResponse.json({ error: 'Kassieren nur bei aktivem Basar möglich' }, { status: 400 });
    }

    // Body: { items: [{ qrCode } | { articleId }] }. Der Preis steht nicht im
    // Vertrag: gebucht wird Article.price, sonst bestimmte ein Kassierer per direktem Aufruf,
    // was dem Verkäufer ausgezahlt wird.
    // clientTxId is an optional idempotency/grouping key sent by the cashier UI (live checkout
    // or offline sync) – persisted on each Sale so the admin transactions view can group items
    // sold in the same checkout.
    // soldAt (ISO time, optional) is the sale time the offline sync sends; see resolveSoldAt.
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: 'Body ist kein gültiges JSON' }, { status: 400 });
    }
    const saleRequest = parseSaleRequest(body);
    if (!saleRequest) {
      return NextResponse.json(
        { error: 'Erwartet { items: [{ qrCode } | { articleId }], clientTxId?, soldAt? }, jeweils als Text, soldAt als Zeitpunkt' },
        { status: 400 }
      );
    }
    const { items, clientTxId, requestedSoldAt } = saleRequest;

    // Ein Warenkorb kann 20+ Artikel haben. Pro Artikel einzeln aufzulösen und einzeln in
    // einer interaktiven Transaktion zu schreiben wären ~5 sequentielle DB-Round-Trips je
    // Artikel – bei 15 Artikeln landet das im Sekundenbereich bis Function-Timeout, und die
    // Kasse steht. Deshalb: alles auflösen in einem Rutsch, alles schreiben in einer
    // Transaktion. Round-Trips sind damit konstant, unabhängig von der Warenkorbgröße.
    const results: Record<string, unknown>[] = new Array(items.length);

    // qrCode ist auf Article nicht unique (gleicher Code über Basare hinweg wiederverwendet),
    // deshalb getrennt abfragen und über basarSeller auf diesen Basar einschränken.
    const qrCodes = items.filter((i) => i.qrCode).map((i) => i.qrCode!);
    const ids = items.filter((i) => !i.qrCode && i.articleId).map((i) => i.articleId!);
    // Der Verkäufer des Artikels kennzeichnet unten Buchungen eigener Artikel durch den Kassierer.
    // isActive und isOrga entscheiden, ob er am Basar teilnimmt (isParticipating).
    const sellerOfArticle = { basarSeller: { select: { sellerId: true, isActive: true, seller: { select: { isOrga: true } } } } } as const;
    const [byQrList, byIdList] = await Promise.all([
      qrCodes.length
        ? prisma.article.findMany({ where: { qrCode: { in: qrCodes }, basarSeller: { basarId } }, include: sellerOfArticle })
        : Promise.resolve([]),
      // Auch per ID nur Artikel *dieses* Basars. Ohne den Filter verkaufte die Kasse einen
      // Artikel aus einem anderen gleichzeitig aktiven Basar – der Online-Scan suchte den
      // QR-Code in jedem aktiven Basar, und Archiv-Übernahmen tragen in jedem Basar denselben
      // Code. Mit Testbasaren neben dem echten ist „zwei Basare aktiv" der Normalfall.
      ids.length ? prisma.article.findMany({ where: { id: { in: ids }, basarSeller: { basarId } }, include: sellerOfArticle }) : Promise.resolve([]),
    ]);
    const byQr = new Map(byQrList.map((a) => [a.qrCode, a]));
    const byId = new Map(byIdList.map((a) => [a.id, a]));

    // Artikel auflösen, Duplikate innerhalb des Warenkorbs abfangen.
    const toSell: { articleId: string; salePrice: number; articleSellerId: number; idx: number }[] = [];
    const seen = new Set<string>();
    items.forEach((item, idx) => {
      const article = item.qrCode ? byQr.get(item.qrCode) : item.articleId ? byId.get(item.articleId) : undefined;
      if (!article) {
        results[idx] = { error: 'Artikel nicht gefunden', item };
        return;
      }
      // Nicht angemeldet: kein Platz, keine AGB-Zustimmung. Die Ablehnung je Position legt der
      // Offline-Sync zur Prüfung, weil der Text nicht "bereits verkauft" lautet.
      if (!isParticipating(article.basarSeller.seller, article.basarSeller)) {
        results[idx] = { error: `Verkäufer ${article.basarSeller.sellerId} ist für diesen Basar nicht angemeldet`, articleId: article.id };
        return;
      }
      if (seen.has(article.id)) {
        // Derselbe Artikel zweimal im selben Request – der zweite kann nicht mehr verkauft werden.
        results[idx] = { error: 'Bereits verkauft', articleId: article.id };
        return;
      }
      seen.add(article.id);
      toSell.push({ articleId: article.id, salePrice: Number(article.price), articleSellerId: article.basarSeller.sellerId, idx });
    });

    if (toSell.length > 0) {
      const priceByArticle = new Map(toSell.map((t) => [t.articleId, t.salePrice]));
      const now = new Date();
      const soldAt = resolveSoldAt(requestedSoldAt, now);
      // Bedingtes Update: nur Artikel, die noch AVAILABLE sind. Race-sicher gegenüber
      // parallelen Kassen und erlaubt den Wiederverkauf nach einem Storno (Sale.articleId
      // ist nicht unique – siehe schema). updateManyAndReturn liefert genau die Zeilen, die
      // wirklich umgestellt wurden; alle anderen waren schon weg.
      const saleIdByArticle = await prisma.$transaction(async (tx) => {
        const updated = await tx.article.updateManyAndReturn({
          where: { id: { in: toSell.map((t) => t.articleId) }, status: 'AVAILABLE' },
          data: { status: 'SOLD', soldAt },
          select: { id: true },
        });
        if (updated.length === 0) return new Map<string, string>();
        const sales = await tx.sale.createManyAndReturn({
          data: updated.map((a) => ({
            basarId,
            articleId: a.id,
            cashierId,
            salePrice: priceByArticle.get(a.id)!,
            soldAt,
            syncedAt: now,
            clientTxId: clientTxId ?? null,
          })),
          select: { id: true, articleId: true },
        });
        return new Map(sales.map((s) => [s.articleId, s.id]));
      });

      // Wiederholung desselben Kassiervorgangs (Antwort verloren, Seite neu geladen, Offline-Sync
      // nach einem doch angekommenen Versuch): was diese clientTxId schon gebucht hat, ist für die
      // Kasse gebucht. Sonst zeigte sie ihr eigenes Kassieren als "Bereits verkauft" an.
      const notUpdatedIds = toSell.filter((t) => !saleIdByArticle.has(t.articleId)).map((t) => t.articleId);
      const earlierSales = clientTxId && notUpdatedIds.length > 0
        ? await prisma.sale.findMany({
            where: { basarId, clientTxId, isCancelled: false, articleId: { in: notUpdatedIds } },
            select: { id: true, articleId: true, salePrice: true },
          })
        : [];
      const earlierSaleByArticle = new Map(earlierSales.map((s) => [s.articleId, s]));

      for (const t of toSell) {
        const saleId = saleIdByArticle.get(t.articleId);
        const earlierSale = earlierSaleByArticle.get(t.articleId);
        if (saleId) {
          results[t.idx] = { success: true, articleId: t.articleId, saleId, salePrice: t.salePrice };
        } else if (earlierSale) {
          results[t.idx] = { success: true, articleId: t.articleId, saleId: earlierSale.id, salePrice: Number(earlierSale.salePrice) };
        } else {
          results[t.idx] = { error: 'Bereits verkauft', articleId: t.articleId };
        }
      }

      // Nicht abgelehnt: Helfer kassieren am Basar auch eigene Artikel. Die Logzeile macht
      // diese Buchungen auffindbar, weil nichts an der Sale-Zeile sie kennzeichnet.
      const ownArticleIds = toSell
        .filter((t) => t.articleSellerId === cashierId && saleIdByArticle.has(t.articleId))
        .map((t) => t.articleId);
      if (ownArticleIds.length > 0) {
        console.log('[SALES] Kassierer bucht eigene Artikel:', { basarId, cashierId, articleIds: ownArticleIds });
      }
    }

    return NextResponse.json({ results });
  } catch (error) {
    console.error('POST /api/basars/[id]/sales error:', error);
    return NextResponse.json({ error: 'Interner Serverfehler' }, { status: 500 });
  }
}
