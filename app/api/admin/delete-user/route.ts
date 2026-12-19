import { NextResponse, NextRequest } from 'next/server';
import { prisma } from '../../../lib/prisma';
import { requireAdmin } from '../../../lib/apiAuth';

const DEPENDENT_DATA_LABELS = [
  ['basarSellers', 'Basar-Teilnahmen'],
  ['sellerArticles', 'Archiv-Artikel'],
  ['cashierSales', 'Kassenbuchungen'],
  ['cancelledSales', 'Stornos'],
  ['cakes', 'Kuchen'],
] as const;

export async function POST(request: NextRequest) {
  const authResult = await requireAdmin();
  if (authResult.response) return authResult.response;

  try {
    const { sellerId } = await request.json();

    if (!sellerId) {
      return NextResponse.json(
        { error: 'Seller ID ist erforderlich' },
        { status: 400 }
      );
    }

    const seller = await prisma.seller.findUnique({
      where: { sellerId: parseInt(sellerId, 10) },
      include: { _count: { select: { basarSellers: true, sellerArticles: true, cashierSales: true, cancelledSales: true, cakes: true } } },
    });

    if (!seller) {
      return NextResponse.json(
        { error: 'Verkäufer/Mitarbeiter nicht gefunden' },
        { status: 404 }
      );
    }

    // Teilnahmen, Artikel und Archiv gingen per Cascade mit, Kassenbuchungen verlören ihren
    // Kassierer (das Storno-Protokoll läse sich dann als "Admin"), Kuchen scheitern am
    // Fremdschlüssel. Deshalb ablehnen statt still mitlöschen.
    const dependentData = DEPENDENT_DATA_LABELS
      .filter(([relation]) => seller._count[relation] > 0)
      .map(([relation, label]) => `${seller._count[relation]} ${label}`);
    if (dependentData.length > 0) {
      return NextResponse.json(
        { error: `Benutzer Nr. ${seller.sellerId} kann nicht gelöscht werden, an ihm hängen: ${dependentData.join(', ')}. Diese Daten gehören zu Abrechnung und Kassenprotokoll.` },
        { status: 409 }
      );
    }

    await prisma.seller.delete({
      where: { sellerId: seller.sellerId },
    });

    console.log('[DELETE-USER] Success:', { sellerId: seller.sellerId });

    return NextResponse.json({
      message: `Benutzer ${seller.firstName} ${seller.lastName} (Nr. ${seller.sellerId}) wurde erfolgreich gelöscht.`,
    });
  } catch (error) {
    console.error('POST /api/admin/delete-user error:', error);
    return NextResponse.json(
      { error: 'Fehler beim Löschen des Benutzers' },
      { status: 500 }
    );
  }
}
