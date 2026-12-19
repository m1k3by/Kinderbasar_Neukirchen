// Fehler-Monitoring: schreibt Fehler in die Tabelle ErrorLog, sichtbar unter /admin/logs.
//
// Der Kern ist installErrorLogger(): `console.error` wird einmal zentral abgegriffen
// (aufgerufen aus instrumentation.ts). Damit sind die 93 bestehenden Aufrufe in app/api/**
// erfasst, ohne dass eine einzige davon angefasst werden musste – und jede künftige
// Fehlerstelle ebenfalls. Ein `logError()`-Helfer hätte 93 Änderungen bedeutet und beim
// 94. Aufruf schon wieder gefehlt.
import { after } from 'next/server';
import { prisma } from './prisma';
import { deliverMail } from './mailQueue';
import { stringify } from './logForward';
import { escapeHtml } from './escapeHtml';
import { rateLimit } from './rateLimit';

/** Spaltenlängen aus prisma/schema.prisma. Zu lange Werte werden gekürzt, nicht verworfen. */
const MAX_LENGTH = { route: 200, message: 500, stack: 4000, userAgent: 300 } as const;

const ALERT_WINDOW_MS = 60 * 60 * 1000;

/**
 * Obergrenze je Quelle: offene Routen erzeugen Fehlerzeilen, und eine Flut füllte sonst die
 * Datenbank, an der auch die Kasse hängt. Je Quelle, damit Browsermeldungen von außen keine
 * Serverfehler verdrängen.
 */
export const MAX_ROWS_PER_MINUTE = 60;

/**
 * Referenz auf die *unersetzte* Ausgabe. Alles, was innerhalb des Loggers selbst schiefgeht,
 * geht ausschließlich hierüber – ein `console.error` im Logger wäre eine Endlosschleife.
 */
const originalConsoleError: typeof console.error = console.error.bind(console);

export interface RecordErrorInput {
  source: 'SERVER' | 'CLIENT';
  message: string;
  route?: string | null;
  stack?: string | null;
  sellerId?: number | null;
  role?: string | null;
  userAgent?: string | null;
}

function clip(value: string | null | undefined, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

/**
 * Verschickt höchstens eine Alarm-Mail pro Stunde und Quelle – über die bestehende MailQueue,
 * nicht über einen zweiten Mailweg. Ohne ADMIN_ALERT_EMAIL passiert nichts; das Protokollieren
 * selbst läuft davon unabhängig weiter.
 *
 * Das `alerted`-Kennzeichen wird gesetzt, *bevor* die Mail eingereiht wird: andersherum
 * würde ein Fehler beim Einreihen die Drosselung offen lassen.
 *
 * ponytail: Drosselung über die Tabelle statt über eine Sperre – zwei Instanzen gleichzeitig
 * können 2 Mails pro Stunde erzeugen. Reicht; ein Redis-Lock erst, wenn das je stört.
 */
async function maybeAlert(id: string, input: RecordErrorInput): Promise<void> {
  // Bewusst direkt aus process.env und nicht über app/lib/env.ts: dieses Modul wird aus
  // instrumentation.ts beim Start geladen, und env.ts wirft beim Import, wenn JWT_SECRET
  // oder ADMIN_PASS fehlen. Das würde den Serverstart abbrechen statt die erste Anfrage.
  const to = process.env.ADMIN_ALERT_EMAIL;
  if (!to) return;

  // Je Quelle: POST /api/errors steht offen, ein anonymer Browserfehler darf den Alarm für
  // einen Serverfehler nicht verbrauchen. SERVER zusätzlich je Stelle: einen Fehlversuch am
  // Admin-Login kann jeder auslösen, er darf den Alarm für andere Stellen nicht verbrauchen.
  // CLIENT nicht je Stelle: die bestimmt der Melder, jede erfundene Stelle löste eine Mail aus.
  const alertScope = input.source === 'SERVER'
    ? { source: input.source, route: input.route ?? null }
    : { source: input.source };
  const recentAlerts = await prisma.errorLog.count({
    where: { ...alertScope, alerted: true, createdAt: { gte: new Date(Date.now() - ALERT_WINDOW_MS) } },
  });
  if (recentAlerts > 0) return;

  await prisma.errorLog.update({ where: { id }, data: { alerted: true } });

  const baseUrl = process.env.NEXT_PUBLIC_BASE_URL || '';
  const where = input.source === 'CLIENT' ? 'im Browser eines Nutzers' : 'auf dem Server';
  const mutedScope = input.source === 'CLIENT' ? where : 'an dieser Stelle';
  const mail = await prisma.mailQueue.create({
    data: {
      to,
      subject: 'Kinderbasar: Fehler aufgetreten',
      html: [
        `<p>Es ist ein Fehler ${where} aufgetreten.</p>`,
        input.route ? `<p><strong>Stelle:</strong> ${escapeHtml(input.route)}</p>` : '',
        `<p><strong>Meldung:</strong> ${escapeHtml(input.message)}</p>`,
        input.sellerId ? `<p><strong>Verkäufer-Nr.:</strong> ${input.sellerId}</p>` : '',
        `<p><a href="${baseUrl}/admin/logs">Alle Fehler ansehen</a></p>`,
        `<p style="color:#666;font-size:12px">Weitere Fehler ${mutedScope} lösen in der nächsten Stunde keine zusätzliche Mail aus.</p>`,
      ].join(''),
    },
  });

  await deliverMail(mail.id);
}

/**
 * Anzahl gerade laufender Schreibvorgänge. Solange > 0, meldet der abgegriffene
 * `console.error` nichts weiter – sonst würde ein Fehler *innerhalb* des Loggers (Prisma,
 * SMTP über deliverMail) den Logger erneut auslösen.
 *
 * ponytail: dadurch geht ein echter, zeitgleicher Fehler in genau diesem Fenster verloren.
 * Er steht weiterhin im Vercel-Log. Sauber wäre AsyncLocalStorage – dafür ist der Gewinn zu klein.
 */
let writing = 0;

/** Schreibt eine Zeile. Wirft nie – ein Protokoll darf keine Anfrage scheitern lassen. */
export async function recordError(input: RecordErrorInput): Promise<void> {
  const message = clip(input.message, MAX_LENGTH.message);
  if (!message) return;

  writing++;
  try {
    if (!(await rateLimit(`errorlog:${input.source}`, { maxRequests: MAX_ROWS_PER_MINUTE, windowMs: 60 * 1000 }))) {
      originalConsoleError(`[ERRORLOG] Mehr als ${MAX_ROWS_PER_MINUTE} Zeilen pro Minute aus ${input.source}, Zeile verworfen:`, message);
      return;
    }
    const row = await prisma.errorLog.create({
      data: {
        source: input.source,
        route: clip(input.route, MAX_LENGTH.route),
        message,
        stack: clip(input.stack, MAX_LENGTH.stack),
        sellerId: input.sellerId ?? null,
        role: clip(input.role, 50),
        userAgent: clip(input.userAgent, MAX_LENGTH.userAgent),
      },
      select: { id: true },
    });
    const route = clip(input.route, MAX_LENGTH.route);
    await maybeAlert(row.id, { ...input, message, route });
  } catch (error) {
    originalConsoleError('[ERRORLOG] Fehler konnte nicht gespeichert werden:', error);
  } finally {
    writing--;
  }
}

/**
 * Konvention in app/api/**: `console.error('GET /api/basars error:', error)`. Alles vor dem
 * ersten Doppelpunkt ist die Fundstelle, ein `Error` in den Argumenten liefert den Stack.
 * Aufrufe, die sich nicht daran halten, verlieren nur die Fundstelle – die Meldung nicht.
 */
export function parseConsoleErrorArgs(args: unknown[]): Omit<RecordErrorInput, 'source'> {
  const first = typeof args[0] === 'string' ? args[0] : '';
  const colon = first.indexOf(':');
  const route = colon > 0 ? first.slice(0, colon).replace(/\s+error$/i, '').trim() : null;
  const error = args.find((a): a is Error => a instanceof Error);

  return {
    route: route || null,
    message: args.map(stringify).join(' ').trim(),
    stack: error?.stack ?? null,
  };
}

let installed = false;

/**
 * Ersetzt `console.error` global. Das Original wird immer zuerst aufgerufen – das Vercel-Log
 * bleibt vollständig, diese Tabelle ist ein zweiter Ort, kein Ersatz.
 */
export function installErrorLogger(): void {
  if (installed) return;
  installed = true;

  console.error = (...args: unknown[]) => {
    originalConsoleError(...args);

    // Prisma protokolliert eigene Warnungen über console.error; würden die erfasst, meldete
    // jeder Datenbankhänger sich selbst. Der Dev-Server von Next spiegelt zusätzlich die
    // Browser-Konsole ins Terminal (`[browser] …`, mit ANSI-Codes davor) – das ist dieselbe
    // Meldung, die der Browser bereits über POST /api/errors meldet, nur ohne Fundstelle
    // und nur auf localhost.
    const first = typeof args[0] === 'string' ? args[0] : '';
    if (writing > 0 || first.startsWith('prisma:') || first.includes('[browser]')) return;

    // Der Schreibvorgang darf die Antwort nicht aufhalten – aber ein freischwebendes Promise
    // genügt dafür nicht: auf Vercel friert die Invocation direkt nach der Antwort ein, und
    // der Insert nach Supabase ist zu diesem Zeitpunkt noch unterwegs. `console.error` steht
    // fast immer im catch-Block unmittelbar vor dem `return` – die Zeile ging deshalb
    // praktisch immer verloren (bis 06.09.2026: null SERVER-Zeilen in der Tabelle, während
    // der CLIENT-Weg über POST /api/errors mit seinem `await` funktionierte).
    //
    // `after()` hält die Invocation offen, bis der Schreibvorgang durch ist – dieselbe
    // Lösung wie bei der MailQueue. Außerhalb eines Requests (Serverstart, Cron-Lauf) gibt
    // es keinen Request-Kontext und `after()` wirft; dort bleibt nur der direkte Aufruf.
    const write = () => recordError({ source: 'SERVER', ...parseConsoleErrorArgs(args) }).catch(() => {});
    try {
      after(write);
    } catch {
      write();
    }
  };
}
