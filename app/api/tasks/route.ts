import { NextResponse } from 'next/server';
import { prisma } from '../../lib/prisma';
import { requireAuth, requireAdmin } from '../../lib/apiAuth';
import { requireBasarAccess } from '../../lib/basarAccess';

export async function GET(request: Request) {
  try {
    const authResult = await requireAuth();
    if (authResult.response) return authResult.response;
    const { auth } = authResult;

    // basarId ist Pflicht, bewusst ohne stillen Fallback auf "alle Basare": genau so ein
    // stiller Fallback hat /admin/tasks monatelang 0 Helfer anzeigen lassen. Fehlt der
    // Parameter, soll der Aufrufer das merken.
    const { searchParams } = new URL(request.url);
    const basarId = searchParams.get('basarId');
    if (!basarId) {
      return NextResponse.json({ error: 'basarId ist erforderlich' }, { status: 400 });
    }
    // Testbasar: Anmeldungen darin nur für Admin und Eingeladene (app/lib/basarAccess.ts).
    const denied = await requireBasarAccess(auth, basarId);
    if (denied) return denied;

    const isAdmin = auth.role === 'admin';
    if (!isAdmin && !auth.sellerId) {
      return NextResponse.json({ error: 'Nicht autorisiert' }, { status: 401 });
    }

    // Task selbst ist basarübergreifend (dieselben Schichten jeden Basar), nur die
    // Anmeldungen werden auf den Basar eingegrenzt. Die Registrierung ist offen: Nicht-Admins
    // bekommen nur ihre eigenen Anmeldungen, ohne Namen. Die Belegung zählt deshalb _count,
    // nicht signups.length – die Liste ist für sie nicht mehr vollständig.
    const tasks = await prisma.task.findMany({
      select: {
        id: true,
        title: true,
        day: true,
        timeFrom: true,
        timeTo: true,
        capacity: true,
        createdAt: true,
        _count: { select: { signups: { where: { basarId } } } },
        signups: isAdmin
          ? {
              where: { basarId },
              select: { sellerId: true, seller: { select: { firstName: true, lastName: true, email: true } } },
            }
          : {
              where: { basarId, sellerId: auth.sellerId },
              select: { sellerId: true },
            },
      },
      orderBy: {
        createdAt: 'asc',
      },
    });

    return NextResponse.json(tasks);
  } catch (error: any) {
    console.error('GET /api/tasks error:', error);
    return NextResponse.json(
      { error: 'Fehler beim Laden der Aufgaben' },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const authResult = await requireAdmin();
    if (authResult.response) return authResult.response;

    const body = await request.json();

    // Validate required fields
    if (!body.title || !body.day || !body.capacity) {
      return NextResponse.json(
        { error: 'Fehlende Pflichtfelder: title, day, capacity' },
        { status: 400 }
      );
    }

    // Task.capacity is Int
    if (!Number.isInteger(body.capacity) || body.capacity <= 0) {
      return NextResponse.json(
        { error: 'Kapazität muss eine ganze Zahl größer 0 sein' },
        { status: 400 }
      );
    }
    
    const task = await prisma.task.create({
      data: {
        title: body.title,
        day: body.day,
        timeFrom: body.timeFrom || null,
        timeTo: body.timeTo || null,
        capacity: body.capacity,
      },
    });

    return NextResponse.json(task);
  } catch (error: any) {
    console.error('POST /api/tasks error:', error);

    return NextResponse.json(
      { error: 'Fehler beim Erstellen der Aufgabe' },
      { status: 500 }
    );
  }
}

export async function PUT(request: Request) {
  try {
    const authResult = await requireAdmin();
    if (authResult.response) return authResult.response;

    const body = await request.json();
    const { id, title, day, timeFrom, timeTo, capacity } = body;

    // Validate required fields
    if (!id) {
      return NextResponse.json(
        { error: 'Task-ID fehlt' },
        { status: 400 }
      );
    }

    if (!title || !day || !capacity) {
      return NextResponse.json(
        { error: 'Fehlende Pflichtfelder: title, day, capacity' },
        { status: 400 }
      );
    }

    // Task.capacity is Int
    if (!Number.isInteger(capacity) || capacity <= 0) {
      return NextResponse.json(
        { error: 'Kapazität muss eine ganze Zahl größer 0 sein' },
        { status: 400 }
      );
    }

    const task = await prisma.task.update({
      where: { id },
      data: {
        title,
        day,
        timeFrom: timeFrom || null,
        timeTo: timeTo || null,
        capacity,
      },
    });

    return NextResponse.json(task);
  } catch (error: any) {
    console.error('PUT /api/tasks error:', error);
    return NextResponse.json(
      { error: 'Fehler beim Aktualisieren der Aufgabe' },
      { status: 500 }
    );
  }
}

export async function DELETE(request: Request) {
  try {
    const authResult = await requireAdmin();
    if (authResult.response) return authResult.response;

    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json(
        { error: 'Task-ID fehlt' },
        { status: 400 }
      );
    }

    // Die Aufgabe gilt für alle Basare. Ein Löschen nähme per Cascade auch die Helfer-Einträge
    // beendeter Basare mit; deshalb erst löschen, wenn keine Einträge mehr bestehen.
    const signupCount = await prisma.taskSignup.count({ where: { taskId: id } });
    if (signupCount > 0) {
      return NextResponse.json(
        { error: `Die Aufgabe hat noch ${signupCount} Helfer-Einträge (über alle Basare, auch beendete) und wird deshalb nicht gelöscht.` },
        { status: 409 }
      );
    }

    await prisma.task.delete({
      where: { id },
    });

    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error('DELETE /api/tasks error:', error);
    return NextResponse.json(
      { error: 'Fehler beim Löschen der Aufgabe' },
      { status: 500 }
    );
  }
}