import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { prisma } from '../../../lib/prisma';
import { drainMailQueue, MAIL_QUEUE_BATCH_SIZE } from '../../../lib/mailQueue';

// Vercel bricht Funktionen sonst früher ab; Zustellung über SMTP ist langsam.
export const maxDuration = 60;

// Eigene Obergrenzen, damit ein Rückstand in einem Lauf abgearbeitet wird, der Lauf aber
// nicht in die Zeitgrenze der Funktion läuft.
const MAX_BATCHES = 5;
const DEADLINE_MS = 45_000;

/** Aufbewahrungsdauer im Fehlerprotokoll (app/lib/errorLog.ts). */
const ERROR_LOG_RETENTION_DAYS = 30;

/**
 * Aufbewahrungsdauer für **zugestellte** Mails in der Warteschlange.
 *
 * `MailQueue.html` enthält den vollständigen Mailtext, bei Registrierungen also das
 * Temp-Passwort im Klartext. Ohne Aufräumen bleibt das unbegrenzt in der Datenbank und
 * wandert in jede Sicherung (`/api/admin/backup`) mit hinaus – gemessen am 20.09.2026:
 * 194 Zeilen, 230 KB, 5,5 % der Sicherungsdatei, ohne jede Obergrenze wachsend.
 */
const MAIL_QUEUE_RETENTION_DAYS = 30;

/**
 * Aufbewahrungsdauer im Chat-Protokoll des Hilfe-Assistenten (app/admin/hilfe). Ein Jahr deckt
 * Frühjahrs- und Herbstbasar ab, damit offene Fragen beider Basare sichtbar bleiben.
 */
const CHAT_LOG_RETENTION_DAYS = 365;

/** Zeitkonstanter Vergleich – ein `===` auf ein Geheimnis verrät es über die Laufzeit. */
function secretMatches(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * GET /api/cron/mail-queue – Auffangnetz für die Mail-Warteschlange, aufgerufen von Vercel
 * Cron (siehe vercel.json).
 *
 * Der Normalfall läuft nicht hierüber: die Einreih-Stellen stellen per `after()` unmittelbar
 * nach der Antwort selbst zu (app/lib/mailQueue.ts). Dieser Lauf fängt ab, was dabei
 * liegengeblieben ist – abgebrochene Invocations, vorübergehend nicht erreichbares SMTP – und
 * arbeitet Rückstände auf. Vom 06.08. bis 26.08.2026 gab es *gar keinen* Auslöser; 36 Mails
 * lagen unversendet in der Tabelle. Diese Route ist der zweite Riegel dagegen.
 *
 * Authentifizierung über CRON_SECRET statt Admin-Cookie: Vercel Cron schickt keinen Login mit,
 * sondern `Authorization: Bearer $CRON_SECRET`. Ist die Variable nicht gesetzt, antwortet die
 * Route mit 503 statt offen zu stehen – ein ungeschützter Endpunkt, der die Warteschlange
 * leert, wäre von außen als Mailversand missbrauchbar.
 */
export async function GET(request: Request) {
  const expected = process.env.CRON_SECRET;
  if (!expected) {
    console.error('GET /api/cron/mail-queue: CRON_SECRET ist nicht gesetzt');
    return NextResponse.json({ error: 'Cron ist nicht konfiguriert' }, { status: 503 });
  }

  const header = request.headers.get('authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!secretMatches(token, expected)) {
    return NextResponse.json({ error: 'Nicht autorisiert' }, { status: 401 });
  }

  const started = Date.now();
  let processed = 0;
  let sent = 0;
  let failed = 0;
  // Own try: a failing drain must not skip the cleanup below.
  let drainError: unknown = null;
  try {
    for (let batch = 0; batch < MAX_BATCHES; batch++) {
      const result = await drainMailQueue();
      processed += result.processed;
      sent += result.sent;
      failed += result.failed;

      // Weniger als ein voller Stapel heißt: nichts mehr da. Ohne diese Bedingung liefe der
      // Lauf MAX_BATCHES mal gegen eine leere Warteschlange.
      if (result.processed < MAIL_QUEUE_BATCH_SIZE) break;
      // Ein voller Stapel ohne einen einzigen Erfolg heißt: SMTP ist gestört. Weitermachen
      // griffe dieselben Mails erneut und verbrauchte in Sekunden alle fünf Versuche – sie
      // stünden nach einem Lauf auf FAILED. Der nächste Lauf (täglich) ist das Backoff.
      if (result.sent === 0) break;
      if (Date.now() - started > DEADLINE_MS) break;
    }
  } catch (error) {
    drainError = error;
    console.error('GET /api/cron/mail-queue drain error:', error, { processed, sent, failed });
  }

  try {
    // Aufraeumen des Fehlerprotokolls haengt hier mit dran statt an einem eigenen Cron:
    // ein taeglicher Lauf existiert schon, und Cron-Eintraege sind bei Vercel knapp. Ohne
    // das waechst die Tabelle unbegrenzt – sie wird bei jedem console.error beschrieben.
    const cutoff = new Date(Date.now() - ERROR_LOG_RETENTION_DAYS * 24 * 60 * 60 * 1000);
    const prunedErrors = (await prisma.errorLog.deleteMany({ where: { createdAt: { lt: cutoff } } })).count;

    // Nur `SENT` wird geloescht, und das `status` im `where` ist Pflicht:
    //  - PENDING ist eine Mail, auf die noch jemand wartet. Weg damit hiesse, sie kommt nie.
    //  - FAILED ist der Beleg, dass eine Mail *nicht* ankam, und die Grundlage zum Nachsenden.
    //    Sie stillschweigend zu entfernen macht den Fehler unsichtbar – genau der Zustand, den
    //    /admin/logs beenden soll.
    // Gefiltert wird ueber createdAt statt sentAt: eine SENT-Zeile ohne sentAt (Altbestand)
    // wuerde von `sentAt: { lt: ... }` nie erfasst und bliebe fuer immer liegen.
    const mailCutoff = new Date(Date.now() - MAIL_QUEUE_RETENTION_DAYS * 24 * 60 * 60 * 1000);
    const prunedMails = (await prisma.mailQueue.deleteMany({
      where: { status: 'SENT', createdAt: { lt: mailCutoff } },
    })).count;

    const chatCutoff = new Date(Date.now() - CHAT_LOG_RETENTION_DAYS * 24 * 60 * 60 * 1000);
    const prunedChatLogs = (await prisma.chatLog.deleteMany({ where: { createdAt: { lt: chatCutoff } } })).count;

    console.log('[CRON] mail-queue:', { processed, sent, failed, prunedErrors, prunedMails, prunedChatLogs });
    if (drainError) {
      return NextResponse.json({ error: 'Interner Serverfehler' }, { status: 500 });
    }
    return NextResponse.json({ processed, sent, failed, prunedErrors, prunedMails, prunedChatLogs });
  } catch (error) {
    console.error('GET /api/cron/mail-queue cleanup error:', error);
    return NextResponse.json({ error: 'Interner Serverfehler' }, { status: 500 });
  }
}
