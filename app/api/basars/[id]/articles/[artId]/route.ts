import { NextResponse } from 'next/server';
import { prisma } from '../../../../../lib/prisma';
import { requireAuth } from '../../../../../lib/apiAuth';
import { requireBasarAccess } from '../../../../../lib/basarAccess';

// DELETE /api/basars/:id/articles/:artId
export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string; artId: string }> }
) {
  try {
    const authResult = await requireAuth();
    if (authResult.response) return authResult.response;
    const { auth } = authResult;
    const { id: basarId, artId } = await params;
    // Testbasar: nur Admin und Eingeladene, sonst 404 (app/lib/basarAccess.ts).
    const denied = await requireBasarAccess(authResult.auth, basarId);
    if (denied) return denied;

    const basar = await prisma.basar.findUnique({ where: { id: basarId } });
    if (!basar) return NextResponse.json({ error: 'Basar nicht gefunden' }, { status: 404 });

    if (basar.status === 'ACTIVE' || basar.status === 'CLOSED') {
      return NextResponse.json({ error: 'Artikel können nach Basar-Start nicht mehr gelöscht werden' }, { status: 400 });
    }

    // Nur Artikel *dieses* Basars: die Statusprüfung oben gilt dem Basar aus der URL. Ohne den
    // Filter ließ sich mit der ID eines offenen Basars ein eigener Artikel aus einem laufenden
    // oder beendeten Basar löschen.
    const article = await prisma.article.findFirst({
      where: { id: artId, basarSeller: { basarId } },
      include: { basarSeller: true, _count: { select: { sales: true } } },
    });
    if (!article) return NextResponse.json({ error: 'Artikel nicht gefunden' }, { status: 404 });

    // Non-admin must own the article
    if (auth.role !== 'admin' && article.basarSeller.sellerId !== auth.sellerId) {
      return NextResponse.json({ error: 'Nicht autorisiert' }, { status: 403 });
    }

    // ACTIVE → OPEN is allowed, so an open basar can hold sold or cancelled articles. Their
    // Sale rows reference the article and belong to the basar's record.
    if (article.status === 'SOLD' || article._count.sales > 0) {
      return NextResponse.json(
        { error: 'Der Artikel wurde in diesem Basar schon verkauft oder storniert und kann nicht gelöscht werden' },
        { status: 409 }
      );
    }

    // Der Archiveintrag (SellerArticle) ist die Vorlage, der Artikel ihre Ausprägung in
    // einem konkreten Basar. War dies die letzte Ausprägung, hat die Vorlage keinen Zweck
    // mehr – und ohne diesen Schritt tauchte der eben gelöschte Artikel sofort wieder unter
    // „Artikel aus früherem Basar übernehmen" auf, weil alreadyInBasar live aus den
    // vorhandenen Artikeln berechnet wird (GET /api/seller-articles). Genau das wirkte wie
    // „der Artikel lässt sich nicht löschen".
    //
    // Hängen noch Artikel aus *anderen* Basaren an der Vorlage, bleibt sie stehen: daran
    // hängt die Historie (siehe CLAUDE.md, „Artikel-Archiv überlebt das Basar-Ende").
    //
    // In einer Transaktion, damit zwischen Löschen und Zählen keine parallele Übernahme in
    // einen anderen Basar durchrutscht und die Vorlage unter ihr wegfällt.
    await prisma.$transaction(async (tx) => {
      await tx.article.delete({ where: { id: artId } });

      if (article.sellerArticleId) {
        // Maßgeblich ist SOLD, nicht „existiert": laut CLAUDE.md entscheidet ausschließlich
        // ein verkaufter Artikel darüber, ob ein Archiveintrag dauerhaft belegt ist –
        // AVAILABLE und RETURNED bleiben übernehmbar und tragen keine Historie.
        //
        // Eine erste Fassung zählte alle verbleibenden Artikel und ließ den Eintrag deshalb
        // stehen, sobald irgendein Rest in einem längst archivierten Basar hing. Genau so
        // ein Fall wurde gemeldet: „qweqwe" hatte drei AVAILABLE-Reste aus geschlossenen
        // Basaren, der Eintrag überlebte das Löschen und stand sofort wieder auf der
        // Übernahmeliste.
        const verkaufte = await tx.article.count({
          where: { sellerArticleId: article.sellerArticleId, status: 'SOLD' },
        });
        if (verkaufte === 0) {
          // Erst abhängen, dann löschen – wie in DELETE /api/seller-articles. Die Reste
          // gehören zur Aufzeichnung ihres jeweiligen Basars und bleiben bestehen; der
          // Fremdschlüssel steht zwar auf SET NULL, aber das steht nirgends im Schema.
          await tx.article.updateMany({
            where: { sellerArticleId: article.sellerArticleId },
            data: { sellerArticleId: null },
          });
          await tx.sellerArticle.delete({ where: { id: article.sellerArticleId } });
        }
      }
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('DELETE /api/basars/[id]/articles/[artId] error:', error);
    return NextResponse.json({ error: 'Interner Serverfehler' }, { status: 500 });
  }
}
