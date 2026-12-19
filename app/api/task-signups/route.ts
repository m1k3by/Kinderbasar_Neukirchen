import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '../../lib/prisma';
import { requireAuth } from '../../lib/apiAuth';
import { requireBasarAccess } from '../../lib/basarAccess';
import { shiftsOverlap } from '../../lib/time';
import { parseSellerId } from '../../lib/sellerIdInput';

export async function POST(req: NextRequest) {
  try {
    const authResult = await requireAuth();
    if (authResult.response) return authResult.response;
    const { auth } = authResult;

    const { taskId, sellerId: bodySellerId, basarId } = await req.json();

    // Testbasar: nur Admin und Eingeladene (app/lib/basarAccess.ts). Fehlt basarId, meldet
    // das die Prüfung weiter unten wie bisher.
    if (typeof basarId === 'string' && basarId) {
      const denied = await requireBasarAccess(auth, basarId);
      if (denied) return denied;
    }

    // Non-admins may only sign up themselves. Admins may sign up any seller.
    let sellerIdInt: number | null;
    if (auth.role === 'admin') {
      sellerIdInt = bodySellerId !== undefined && bodySellerId !== null ? parseSellerId(bodySellerId) : null;
    } else {
      if (!auth.sellerId) {
        return NextResponse.json({ error: 'Nicht autorisiert' }, { status: 401 });
      }
      if (bodySellerId !== undefined && bodySellerId !== null) {
        const requestedSellerId = parseSellerId(bodySellerId);
        if (requestedSellerId !== auth.sellerId) {
          return NextResponse.json({ error: 'Nicht autorisiert' }, { status: 403 });
        }
      }
      sellerIdInt = auth.sellerId;
    }

    if (!taskId || !sellerIdInt || !basarId) {
      return NextResponse.json(
        { error: 'taskId, sellerId und basarId sind erforderlich' },
        { status: 400 }
      );
    }

    // Hole die Aufgabe, für die sich der User anmelden will (capacity is re-counted fresh
    // inside the transaction below, so the full signups list isn't needed here)
    const targetTask = await prisma.task.findUnique({
      where: { id: taskId },
    });

    if (!targetTask) {
      return NextResponse.json({ error: 'Aufgabe nicht gefunden' }, { status: 404 });
    }

    // Prüfen und Anmelden in einer Transaktion hinter zwei Zeilensperren (Muster wie
    // POST /api/basars/[id]/articles). Immer in derselben Reihenfolge, Person vor Aufgabe,
    // damit sich zwei Anfragen nicht gegenseitig blockieren:
    // - die Person: Dublette und Überschneidung hängen an ihren Anmeldungen. Ein Doppeltipp
    //   oder zwei Schichten kurz nacheinander bestanden sonst beide die Prüfung.
    // - die Aufgabe: zwei gleichzeitige Requests zählen sonst beide, bevor einer geschrieben
    //   hat, und überbuchen die Kapazität (z. B. wenn die Helferliste öffnet).
    const outcome = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "Seller" WHERE "sellerId" = ${sellerIdInt} FOR UPDATE`;

      // Bereits angemeldet – im *selben* Basar. Dieselbe Schicht in einem anderen Basar ist
      // eine eigene Anmeldung, deshalb ist basarId Teil des Unique-Keys.
      const existing = await tx.taskSignup.findUnique({
        where: {
          taskId_sellerId_basarId: {
            taskId,
            sellerId: sellerIdInt,
            basarId,
          },
        },
      });
      if (existing) return { kind: 'alreadySignedUp' } as const;

      if (targetTask.timeFrom && targetTask.timeTo) {
        // Nur Anmeldungen desselben Basars können sich überschneiden – eine Schicht aus
        // einem vergangenen Basar darf die Eintragung im aktuellen nicht blockieren.
        const userSignups = await tx.taskSignup.findMany({
          where: { sellerId: sellerIdInt, basarId },
          include: { task: true },
        });
        // Gleicher Tag und mehr als die erlaubte Kulanz Überschneidung?
        const overlapping = userSignups.find(
          (s) => s.task.day === targetTask.day && shiftsOverlap(targetTask, s.task)
        );
        if (overlapping) return { kind: 'overlap', task: overlapping.task } as const;
      }

      await tx.$queryRaw`SELECT 1 FROM "Task" WHERE id = ${taskId} FOR UPDATE`;
      const currentCount = await tx.taskSignup.count({ where: { taskId, basarId } });
      if (currentCount >= targetTask.capacity) return { kind: 'full' } as const;

      const signup = await tx.taskSignup.create({
        data: {
          taskId,
          sellerId: sellerIdInt,
          basarId,
        },
      });
      return { kind: 'created', signup } as const;
    });

    if (outcome.kind === 'alreadySignedUp') {
      return NextResponse.json({ error: 'Bereits für diese Aufgabe angemeldet' }, { status: 400 });
    }
    if (outcome.kind === 'overlap') {
      const t = outcome.task;
      return NextResponse.json(
        { error: `Eintragung nicht möglich! Du hast dich bereits für "${t.title}" (${t.timeFrom} - ${t.timeTo}) am ${t.day} eingetragen.` },
        { status: 400 }
      );
    }
    if (outcome.kind === 'full') {
      return NextResponse.json({ error: 'Keine Plätze mehr verfügbar' }, { status: 400 });
    }

    return NextResponse.json({ success: true, signup: outcome.signup });
  } catch (error) {
    console.error('POST /api/task-signups error:', error);
    return NextResponse.json(
      { error: 'Fehler beim Anmelden' },
      { status: 500 }
    );
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const authResult = await requireAuth();
    if (authResult.response) return authResult.response;
    const { auth } = authResult;

    const { searchParams } = new URL(req.url);
    const taskId = searchParams.get('taskId');
    const bodySellerId = searchParams.get('sellerId');
    const basarId = searchParams.get('basarId');

    if (basarId) {
      const denied = await requireBasarAccess(auth, basarId);
      if (denied) return denied;
    }

    // Non-admins may only remove themselves. Admins may remove any seller.
    let sellerIdInt: number | null;
    if (auth.role === 'admin') {
      sellerIdInt = bodySellerId ? parseSellerId(bodySellerId) : null;
    } else {
      if (!auth.sellerId) {
        return NextResponse.json({ error: 'Nicht autorisiert' }, { status: 401 });
      }
      if (bodySellerId !== null && bodySellerId !== '') {
        const requestedSellerId = parseSellerId(bodySellerId);
        if (requestedSellerId !== auth.sellerId) {
          return NextResponse.json({ error: 'Nicht autorisiert' }, { status: 403 });
        }
      }
      sellerIdInt = auth.sellerId;
    }

    if (!taskId || !sellerIdInt || !basarId) {
      return NextResponse.json(
        { error: 'taskId, sellerId und basarId sind erforderlich' },
        { status: 400 }
      );
    }

    // deleteMany instead of delete: a second tap finds no row, and delete() would throw (500).
    const { count } = await prisma.taskSignup.deleteMany({
      where: { taskId, sellerId: sellerIdInt, basarId },
    });
    if (count === 0) {
      return NextResponse.json({ error: 'Anmeldung nicht gefunden' }, { status: 404 });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('DELETE /api/task-signups error:', error);
    return NextResponse.json(
      { error: 'Fehler beim Austragen' },
      { status: 500 }
    );
  }
}
