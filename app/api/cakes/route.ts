import { NextResponse } from 'next/server';
import { prisma } from '../../lib/prisma';
import { requireAuth } from '../../lib/apiAuth';
import { requireBasarAccess } from '../../lib/basarAccess';
import { parseSellerId } from '../../lib/sellerIdInput';

const MAX_CAKE_NAME_LENGTH = 100;

/** Trimmed name, or null when it is no text, empty or too long. */
function parseCakeName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed === '' || trimmed.length > MAX_CAKE_NAME_LENGTH) return null;
  return trimmed;
}

const INVALID_CAKE_NAME = `Kuchenname muss Text mit 1 bis ${MAX_CAKE_NAME_LENGTH} Zeichen sein`;

// GET /api/cakes – list this basar's cake entries so sellers/employees can see which cake
// types already exist (without seeing who is bringing them, only `mine`). Admins get full
// seller details.
export async function GET(request: Request) {
  try {
    const authResult = await requireAuth();
    if (authResult.response) return authResult.response;
    const { auth } = authResult;

    const { searchParams } = new URL(request.url);
    const basarId = searchParams.get('basarId');
    if (!basarId) {
      return NextResponse.json({ error: 'basarId ist erforderlich' }, { status: 400 });
    }
    // Testbasar: nur Admin und Eingeladene (app/lib/basarAccess.ts).
    const denied = await requireBasarAccess(auth, basarId);
    if (denied) return denied;

    const cakes = await prisma.cake.findMany({
      where: { basarId },
      select: {
        id: true,
        cakeName: true,
        sellerId: true,
        ...(auth.role === 'admin'
          ? {
              seller: {
                select: {
                  firstName: true,
                  lastName: true,
                  email: true,
                },
              },
            }
          : {}),
      },
    });

    if (auth.role === 'admin') {
      return NextResponse.json(cakes);
    }
    // Die Registrierung ist offen: fremde Nummern gehen nicht an Verkäufer, nur ob es der
    // eigene Kuchen ist.
    return NextResponse.json(cakes.map(({ id, cakeName, sellerId }) => ({ id, cakeName, mine: sellerId === auth.sellerId })));
  } catch (error: any) {
    console.error('GET /api/cakes error:', error);
    return NextResponse.json(
      { error: 'Fehler beim Laden der Kuchen' },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const authResult = await requireAuth();
    if (authResult.response) return authResult.response;
    const { auth } = authResult;

    const body = await request.json();

    if (!body.cakeName || !body.sellerId || !body.basarId) {
      return NextResponse.json(
        { error: 'Fehlende Pflichtfelder: cakeName, sellerId, basarId' },
        { status: 400 }
      );
    }
    const cakeName = parseCakeName(body.cakeName);
    if (cakeName === null) {
      return NextResponse.json({ error: INVALID_CAKE_NAME }, { status: 400 });
    }
    // Testbasar: nur Admin und Eingeladene (app/lib/basarAccess.ts).
    const denied = await requireBasarAccess(auth, String(body.basarId));
    if (denied) return denied;

    const sellerIdInt = parseSellerId(body.sellerId);

    if (sellerIdInt === null) {
      return NextResponse.json(
        { error: 'Ungültige Verkäufer-ID' },
        { status: 400 }
      );
    }

    // Non-admins may only create cakes for themselves
    if (auth.role !== 'admin' && sellerIdInt !== auth.sellerId) {
      return NextResponse.json({ error: 'Nicht autorisiert' }, { status: 403 });
    }

    const cake = await prisma.cake.create({
      data: {
        cakeName,
        sellerId: sellerIdInt,
        basarId: body.basarId,
      },
      include: {
        seller: {
          select: {
            firstName: true,
            lastName: true,
            email: true,
          },
        },
      },
    });

    return NextResponse.json(cake);
  } catch (error: any) {
    console.error('POST /api/cakes error:', error);
    return NextResponse.json(
      { error: 'Fehler beim Erstellen des Kuchens' },
      { status: 500 }
    );
  }
}

export async function PUT(request: Request) {
  try {
    const authResult = await requireAuth();
    if (authResult.response) return authResult.response;
    const { auth } = authResult;

    const body = await request.json();
    const { id } = body;

    if (!id || !body.cakeName) {
      return NextResponse.json(
        { error: 'ID und Kuchenname sind erforderlich' },
        { status: 400 }
      );
    }
    const cakeName = parseCakeName(body.cakeName);
    if (cakeName === null) {
      return NextResponse.json({ error: INVALID_CAKE_NAME }, { status: 400 });
    }

    if (auth.role !== 'admin') {
      const existing = await prisma.cake.findUnique({ where: { id } });
      if (!existing || existing.sellerId !== auth.sellerId) {
        return NextResponse.json({ error: 'Nicht autorisiert' }, { status: 403 });
      }
    }

    const cake = await prisma.cake.update({
      where: { id },
      data: { cakeName },
    });

    return NextResponse.json(cake);
  } catch (error: any) {
    console.error('PUT /api/cakes error:', error);
    return NextResponse.json(
      { error: 'Fehler beim Aktualisieren des Kuchens' },
      { status: 500 }
    );
  }
}

export async function DELETE(request: Request) {
  try {
    const authResult = await requireAuth();
    if (authResult.response) return authResult.response;
    const { auth } = authResult;

    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json(
        { error: 'ID ist erforderlich' },
        { status: 400 }
      );
    }

    if (auth.role !== 'admin') {
      const existing = await prisma.cake.findUnique({ where: { id } });
      if (!existing || existing.sellerId !== auth.sellerId) {
        return NextResponse.json({ error: 'Nicht autorisiert' }, { status: 403 });
      }
    }

    await prisma.cake.delete({ where: { id } });

    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error('DELETE /api/cakes error:', error);
    return NextResponse.json(
      { error: 'Fehler beim Löschen des Kuchens' },
      { status: 500 }
    );
  }
}
