import { NextResponse } from 'next/server';
import { prisma } from '../../../../lib/prisma';
import { requireAdmin } from '../../../../lib/apiAuth';
import { BasarStatus } from '@prisma/client';
// Übergänge aus app/lib/basarStatus.ts – dieselbe Quelle wie die Knöpfe auf /admin/basars/[id].
import { NEXT_STATUS as TRANSITIONS, PREVIOUS_STATUS as PREVIOUS } from '../../../../lib/basarStatus';

const VALID_STATUSES: BasarStatus[] = ['DRAFT', 'OPEN', 'ACTIVE', 'CLOSED'];

// PATCH /api/basars/:id/status – one step forward or back to the status in the body (admin only)
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const authResult = await requireAdmin();
    if (authResult.response) return authResult.response;

    const { id } = await params;
    const basar = await prisma.basar.findUnique({ where: { id } });
    if (!basar) return NextResponse.json({ error: 'Basar nicht gefunden' }, { status: 404 });

    // Das Ziel ist Pflicht: ohne Ziel würde eine doppelt gesendete Anfrage zwei Stufen schalten.
    const body = await request.json().catch(() => ({}));
    const newStatus: BasarStatus | undefined = body.status;
    if (!newStatus) {
      return NextResponse.json({ error: 'Zielstatus fehlt' }, { status: 400 });
    }
    if (!VALID_STATUSES.includes(newStatus)) {
      return NextResponse.json({ error: 'Ungültiger Statusübergang' }, { status: 400 });
    }
    if (newStatus !== TRANSITIONS[basar.status] && newStatus !== PREVIOUS[basar.status]) {
      return NextResponse.json({ error: 'Ungültiger Statusübergang' }, { status: 400 });
    }

    // Wiederöffnen löscht die Abrechnungen: jede bestehende sperrt das Storno ihres Verkäufers
    // (DELETE /api/sales/[id]), und nach weiteren Verkäufen stimmen ihre Zahlen nicht mehr.
    // Nach dem erneuten Schließen erzeugt POST /settlements sie neu.
    let updated;
    if (basar.status === 'CLOSED' && newStatus === 'ACTIVE') {
      [, updated] = await prisma.$transaction([
        prisma.settlement.deleteMany({ where: { basarId: id } }),
        prisma.basar.update({ where: { id }, data: { status: newStatus } }),
      ]);
    } else {
      updated = await prisma.basar.update({ where: { id }, data: { status: newStatus } });
    }
    return NextResponse.json({ status: updated.status, message: `Status geändert zu: ${updated.status}` });
  } catch (error) {
    console.error('PATCH /api/basars/[id]/status error:', error);
    return NextResponse.json({ error: 'Interner Serverfehler' }, { status: 500 });
  }
}
