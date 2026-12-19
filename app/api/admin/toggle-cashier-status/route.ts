import { NextResponse } from 'next/server';
import { prisma } from '../../../lib/prisma';
import { requireAdmin } from '../../../lib/apiAuth';

export async function POST(request: Request) {
  try {
    const authResult = await requireAdmin();
    if (authResult.response) return authResult.response;

    // Zielwert statt Umschalten: ein Doppelklick setzt denselben Wert zweimal.
    const { sellerId, value } = await request.json();
    if (!sellerId) return NextResponse.json({ error: 'Seller ID fehlt' }, { status: 400 });
    if (typeof value !== 'boolean') return NextResponse.json({ error: 'value (boolean) ist ein Pflichtfeld' }, { status: 400 });

    const seller = await prisma.seller.findUnique({
      where: { sellerId: typeof sellerId === 'string' ? parseInt(sellerId, 10) : sellerId },
    });
    if (!seller) return NextResponse.json({ error: 'Verkäufer nicht gefunden' }, { status: 404 });

    const updated = await prisma.seller.update({
      where: { sellerId: seller.sellerId },
      data: { isCashier: value },
    });

    // middleware.ts reads isCashier from the token, the cashier API from the database
    // (requireCashier). A grant reaches the token only at the next login; a revoke blocks
    // the API at once.
    return NextResponse.json({
      message: updated.isCashier
        ? 'Kassierer-Status aktiviert. Die Person muss sich einmal ab- und neu anmelden, bevor sie die Kasse öffnen kann.'
        : 'Kassierer-Status deaktiviert. Kassieren und Stornieren sind ab sofort gesperrt.',
      isCashier: updated.isCashier,
    });
  } catch (error) {
    console.error('POST /api/admin/toggle-cashier-status error:', error);
    return NextResponse.json({ error: 'Interner Serverfehler' }, { status: 500 });
  }
}
