import { NextResponse, NextRequest } from 'next/server';
import { prisma } from '../../../lib/prisma';
import { requireAdmin } from '../../../lib/apiAuth';
import { setEmployeeStatus } from '../../../lib/employeeRole';

export async function POST(request: NextRequest) {
  try {
    const authResult = await requireAdmin();
    if (authResult.response) return authResult.response;

    const body = await request.json();
    // Zielwert statt Umschalten: ein Doppelklick stufte sonst zurück und nahm das
    // Orga-Kennzeichen unbemerkt mit.
    const { sellerId, value } = body;

    if (!sellerId) {
      return NextResponse.json({ error: 'Verkäufer-ID ist erforderlich' }, { status: 400 });
    }
    if (typeof value !== 'boolean') {
      return NextResponse.json({ error: 'value (boolean) ist ein Pflichtfeld' }, { status: 400 });
    }

    // Parse sellerId to integer
    const sellerIdInt = typeof sellerId === 'string' ? parseInt(sellerId, 10) : sellerId;

    if (isNaN(sellerIdInt)) {
      return NextResponse.json({ error: 'Ungültige Verkäufer-ID' }, { status: 400 });
    }

    // Get current seller
    const seller = await prisma.seller.findUnique({
      where: { sellerId: sellerIdInt },
    });

    if (!seller) {
      return NextResponse.json({ error: 'Verkäufer nicht gefunden' }, { status: 404 });
    }

    const nextIsEmployee = value;

    // Orga faellt beim Zurueckstufen mit weg – die Regel steht in setEmployeeStatus,
    // weil sie seit der Selbstbedienung (app/api/me/role) zwei Aufrufer hat.
    const updatedSeller = await setEmployeeStatus(sellerIdInt, nextIsEmployee);

    const orgaRemoved = !nextIsEmployee && seller.isOrga;

    return NextResponse.json({ 
      success: true, 
      isEmployee: updatedSeller.isEmployee,
      isOrga: updatedSeller.isOrga,
      message: `Rolle wurde geändert zu ${updatedSeller.isEmployee ? 'Mitarbeiter' : 'Verkäufer'}`
        + (orgaRemoved ? ' – Orga-Kennzeichen wurde dabei entfernt' : '')
    });
  } catch (error: any) {
    console.error('POST /api/admin/toggle-employee-status error:', error);
    return NextResponse.json(
      { error: 'Fehler beim Ändern der Rolle' },
      { status: 500 }
    );
  }
}
