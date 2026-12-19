import { NextResponse, after } from 'next/server';
import { getAuth } from '../../lib/apiAuth';
import { rateLimit } from '../../lib/rateLimit';
import { recordError, type RecordErrorInput } from '../../lib/errorLog';
import { getClientIp } from '../../lib/clientIp';
import { reportedRoute } from '../../lib/clientErrorRoute';

/**
 * POST /api/errors – Fehlermeldung aus dem Browser eines Nutzers.
 *
 * Bewusst *nicht* im matcher von middleware.ts: ein Absturz auf /login oder /register trifft
 * gerade Nichtangemeldete, und genau die sieht man sonst nie. Angemeldete werden über
 * getAuth() erkannt – nur dadurch steht in der Adminsicht, *wem* etwas nicht geklappt hat.
 *
 * Antwortet immer schnell und ohne Inhalt: der Melder ist eine Seite, die ohnehin gerade
 * kaputt ist, und darf durch das Melden nicht zusätzlich hängen.
 */
export async function POST(request: Request) {
  try {
    // Der Endpunkt steht offen; ohne Begrenzung könnte eine Render-Schleife (oder jemand von
    // außen) die Tabelle fluten und die Adminsicht damit unbrauchbar machen.
    if (!(await rateLimit(`errors:ip:${getClientIp(request)}`, { maxRequests: 20, windowMs: 15 * 60 * 1000 }))) {
      return NextResponse.json({ error: 'Zu viele Meldungen' }, { status: 429 });
    }

    // Ein unlesbarer Body ist ein Fehler des Melders: 400 über die Prüfung unten, nicht über
    // console.error, das eine SERVER-Zeile schriebe.
    const body = await request.json().catch(() => null);
    const { message, route, stack } = body ?? {};

    if (!message || typeof message !== 'string' || !message.trim()) {
      return NextResponse.json({ error: 'message ist erforderlich' }, { status: 400 });
    }

    const auth = await getAuth();

    const report: RecordErrorInput = {
      source: 'CLIENT',
      message,
      // Auch hier, nicht nur im Browser: ein Gerät mit altem Seitenstand sendet den Pfad roh.
      route: typeof route === 'string' ? reportedRoute(route) : null,
      stack: typeof stack === 'string' ? stack : null,
      sellerId: auth?.sellerId ?? null,
      role: auth?.role ?? null,
      userAgent: request.headers.get('user-agent'),
    };
    // recordError stellt gegebenenfalls auch die Alarmmail per SMTP zu. after() hält die
    // Invocation dafür offen, ohne dass die Antwort darauf wartet.
    after(() => recordError(report));

    return new NextResponse(null, { status: 204 });
  } catch (error) {
    console.error('POST /api/errors error:', error);
    return NextResponse.json({ error: 'Interner Serverfehler' }, { status: 500 });
  }
}
