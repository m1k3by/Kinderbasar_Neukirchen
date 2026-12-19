import { NextResponse } from 'next/server';
import { prisma } from '../../../lib/prisma';
import { requireAdmin } from '../../../lib/apiAuth';
import { drainMailQueue } from '../../../lib/mailQueue';

// POST /api/admin/mail-queue – arbeitet einen Stapel freier PENDING-Zeilen ab und sendet sie
// über SMTP (drainMailQueue). FAILED-Zeilen fasst der Lauf nicht an.
//
// Der Normalfall läuft nicht hierüber: die Einreih-Stellen stellen per `after()` selbst zu, und
// der Cron (`GET /api/cron/mail-queue`) räumt Liegengebliebenes täglich ab. Diese Route ist der
// Weg, einen Rückstand von Hand abzuarbeiten, ohne auf den nächsten Cron-Lauf zu warten. Ein
// Aufruf ist ein Wiederholungsdurchgang; der Abstand zwischen den Aufrufen ist das Backoff.
export async function POST() {
  try {
    const authResult = await requireAdmin();
    if (authResult.response) return authResult.response;

    return NextResponse.json(await drainMailQueue());
  } catch (error) {
    console.error('POST /api/admin/mail-queue error:', error);
    return NextResponse.json({ error: 'Interner Serverfehler' }, { status: 500 });
  }
}

// GET /api/admin/mail-queue – listet die letzten endgültig gescheiterten Mails (status FAILED,
// also MAIL_QUEUE_MAX_ATTEMPTS Versuche verbraucht). Sonst sähe ein Admin nicht, dass eine
// Mail nie ankam.
export async function GET(request: Request) {
  try {
    const authResult = await requireAdmin();
    if (authResult.response) return authResult.response;

    const url = new URL(request.url);
    const limitParam = parseInt(url.searchParams.get('limit') || '50', 10);
    const limit = Math.min(Math.max(Number.isFinite(limitParam) ? limitParam : 50, 1), 200);

    const failures = await prisma.mailQueue.findMany({
      where: { status: 'FAILED' },
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: { id: true, to: true, subject: true, attempts: true, lastError: true, createdAt: true, sentAt: true },
    });

    return NextResponse.json({ failures });
  } catch (error) {
    console.error('GET /api/admin/mail-queue error:', error);
    return NextResponse.json({ error: 'Interner Serverfehler' }, { status: 500 });
  }
}
