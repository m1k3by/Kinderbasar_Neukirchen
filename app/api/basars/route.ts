import { NextResponse } from 'next/server';
import { prisma } from '../../lib/prisma';
import { requireAuth, requireAdmin } from '../../lib/apiAuth';
import { participationPayload } from '../../lib/participation';
import { buildBasarData } from '../../lib/basarPayload';
import { visibleBasarWhere } from '../../lib/basarAccess';

const MAX_LIMIT = 100;

/** Missing → fallback. Anything but digits, or 0 → null. */
function parsePositiveInt(value: string | null, fallback: number): number | null {
  if (value === null) return fallback;
  if (!/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return parsed >= 1 ? parsed : null;
}

// GET /api/basars – list all basars (any logged-in user)
export async function GET(request: Request) {
  try {
    const authResult = await requireAuth();
    if (authResult.response) return authResult.response;
    const { auth } = authResult;

    const { searchParams } = new URL(request.url);
    const page = parsePositiveInt(searchParams.get('page'), 1);
    const limit = parsePositiveInt(searchParams.get('limit'), 50);
    if (page === null || limit === null || limit > MAX_LIMIT) {
      return NextResponse.json(
        { error: `page und limit müssen ganze Zahlen ab 1 sein, limit höchstens ${MAX_LIMIT}` },
        { status: 400 }
      );
    }
    const skip = (page - 1) * limit;

    const archived = searchParams.get('archived') === 'true';
    // Testbasare nur für Admin und Eingeladene (app/lib/basarAccess.ts). Für alle anderen
    // Basare ist das ein Nichts-Filter: { isTest: false } trifft sie alle wie bisher.
    const isAdmin = auth.role === 'admin';
    // Ein Entwurf trägt Termine, Gebühr und Provision, bevor sie feststehen: nur für den Admin.
    const where = {
      isArchived: archived,
      ...(isAdmin ? {} : { status: { not: 'DRAFT' as const } }),
      ...visibleBasarWhere(auth),
    };

    const [rows, total, me] = await Promise.all([
      prisma.basar.findMany({
        where,
        skip,
        take: limit,
        orderBy: { eventDate: 'desc' },
        include: {
          // Zählt nur aktive Teilnahmen – abgemeldete BasarSeller-Zeilen bleiben
          // wegen der Artikel-Historie erhalten, dürfen aber nicht gegen maxSellers zählen.
          _count: { select: { basarSellers: { where: { isActive: true } } } },
          // Nur die eigene Teilnahme, keine fremden Sellerdaten (siehe GET /api/basars/[id]).
          ...(!isAdmin && auth.sellerId
            ? { basarSellers: { where: { sellerId: auth.sellerId }, select: { isActive: true, activatedAt: true } } }
            : {}),
        },
      }),
      prisma.basar.count({ where }),
      // Orga gilt in jedem Basar als teilnehmend (app/lib/participation.ts). Aus der
      // Datenbank gelesen statt aus dem Token, das den alten Wert behielte.
      !isAdmin && auth.sellerId
        ? prisma.seller.findUnique({ where: { sellerId: auth.sellerId }, select: { isOrga: true } })
        : Promise.resolve(null),
    ]);

    const basars = rows.map((b) => {
      if (isAdmin || !('basarSellers' in b)) return b;
      const { basarSellers, ...rest } = b as typeof b & { basarSellers: { isActive: boolean; activatedAt: Date | null }[] };
      return { ...rest, myParticipation: participationPayload(me, basarSellers[0]) };
    });

    return NextResponse.json({ basars, total, page, limit });
  } catch (error) {
    console.error('GET /api/basars error:', error);
    return NextResponse.json({ error: 'Interner Serverfehler' }, { status: 500 });
  }
}

// POST /api/basars – create basar (admin only)
export async function POST(request: Request) {
  try {
    const authResult = await requireAdmin();
    if (authResult.response) return authResult.response;

    const body = await request.json();
    const result = buildBasarData(body, 'create');
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: 400 });
    }

    const basar = await prisma.basar.create({
      data: result.data as Parameters<typeof prisma.basar.create>[0]['data'],
    });

    return NextResponse.json(basar, { status: 201 });
  } catch (error) {
    console.error('POST /api/basars error:', error);
    return NextResponse.json({ error: 'Interner Serverfehler' }, { status: 500 });
  }
}
