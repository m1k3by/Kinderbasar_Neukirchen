import { prisma } from './prisma';
import { sendMail } from './mail';

export const MAIL_QUEUE_BATCH_SIZE = 20;
export const MAIL_QUEUE_MAX_ATTEMPTS = 5;
/** Länger als jedes Zeitlimit einer Funktion: danach sendet der Lauf, der sie belegt hat, nicht mehr. */
const MAIL_CLAIM_TIMEOUT_MS = 60 * 60 * 1000;

/** Filter für Zeilen, die kein laufender Versand belegt: nie belegt oder Belegung abgelaufen. */
function unclaimedMailWhere(now: Date) {
  return { OR: [{ sentAt: null }, { sentAt: { lt: new Date(now.getTime() - MAIL_CLAIM_TIMEOUT_MS) } }] };
}

type QueuedMail = {
  id: string;
  to: string;
  subject: string;
  html: string;
  attempts: number;
};

/**
 * Sendet eine Zeile und schreibt das Ergebnis zurück. SMTP-Fehler landen als attempts+1 mit
 * lastError, nicht als Ausnahme – der Aufrufer verarbeitet weiter. Erst nach
 * MAIL_QUEUE_MAX_ATTEMPTS wird die Zeile FAILED und damit nicht mehr automatisch wiederholt;
 * sie bleibt über GET /api/admin/mail-queue sichtbar, und der Cron löscht sie nicht (nur SENT).
 *
 * Vor dem Senden belegt der Lauf die Zeile mit sentAt (Status bleibt PENDING). Nur wer sie
 * belegt, sendet, und ein SMTP-Fehler gibt sie sofort wieder frei. Scheitert nach dem Versand
 * das Schreiben von SENT oder bricht die Invocation während SMTP ab, bleibt die Belegung
 * stehen und läuft nach MAIL_CLAIM_TIMEOUT_MS ab (unclaimedMailWhere). Lieber selten eine Mail
 * doppelt als eine Registrierungsmail, die still liegen bleibt.
 */
async function deliverRow(mail: QueuedMail): Promise<'sent' | 'failed' | 'claimedElsewhere'> {
  const now = new Date();
  const { count: claimed } = await prisma.mailQueue.updateMany({
    where: { id: mail.id, status: 'PENDING', ...unclaimedMailWhere(now) },
    data: { sentAt: now },
  });
  if (claimed === 0) return 'claimedElsewhere';

  try {
    await sendMail(mail.to, mail.subject, mail.html);
  } catch (error) {
    const attempts = mail.attempts + 1;
    const message = error instanceof Error ? error.message : String(error);
    await prisma.mailQueue.update({
      where: { id: mail.id },
      data: {
        attempts,
        status: attempts >= MAIL_QUEUE_MAX_ATTEMPTS ? 'FAILED' : 'PENDING',
        sentAt: null,
        lastError: message.substring(0, 1000),
      },
    });
    console.error('[MAIL-QUEUE] Send failed:', { id: mail.id, to: mail.to, attempts, error });
    return 'failed';
  }

  try {
    await prisma.mailQueue.update({
      where: { id: mail.id },
      data: { status: 'SENT', lastError: null },
    });
  } catch (error) {
    console.error('[MAIL-QUEUE] Sent, but status SENT not recorded; the row stays PENDING with sentAt and is sent again once the claim expires:', { id: mail.id, claimTimeoutMs: MAIL_CLAIM_TIMEOUT_MS, error });
  }
  return 'sent';
}

/**
 * Sendet genau die eine frisch eingereihte Zeile. Gedacht für `after()` direkt nach dem
 * Einreihen: die Antwort ist beim Aufruf schon raus, langsames SMTP verzögert also niemanden.
 *
 * Bewusst *eine* Zeile statt eines Stapels: zwei gleichzeitige Registrierungen würden sonst
 * denselben PENDING-Satz greifen und Mails doppelt verschicken. Jede Invocation kümmert sich
 * nur um ihre eigene Zeile; Liegengebliebenes räumt drainMailQueue() ab.
 *
 * Wirft nie – eine nicht zustellbare Mail darf keine bereits beantwortete Anfrage
 * nachträglich als Fehler erscheinen lassen. Das Ergebnis sagt, ob dieser Aufruf die Mail
 * versendet hat: wer vor der Antwort zustellt, meldet dem Aufrufer damit den Fehlschlag.
 */
export async function deliverMail(id: string): Promise<boolean> {
  try {
    const mail = await prisma.mailQueue.findUnique({
      where: { id },
      select: { id: true, to: true, subject: true, html: true, attempts: true, status: true },
    });
    // Schon versendet (z. B. weil zwischenzeitlich ein Stapellauf lief)? Dann nichts tun.
    if (!mail || mail.status !== 'PENDING') return false;
    return (await deliverRow(mail)) === 'sent';
  } catch (error) {
    console.error('[MAIL-QUEUE] deliverMail failed:', { id, error });
    return false;
  }
}

/**
 * Arbeitet einen Stapel ab: alle freien PENDING-Zeilen. Eine Zeile mit Fehlversuchen bleibt
 * PENDING, bis MAIL_QUEUE_MAX_ATTEMPTS erreicht ist; FAILED wird nicht wiederholt. Ein Aufruf
 * ist ein Wiederholungsdurchgang – der Abstand zwischen den Aufrufen ist das Backoff.
 */
export async function drainMailQueue(): Promise<{ processed: number; sent: number; failed: number }> {
  const batch = await prisma.mailQueue.findMany({
    where: { status: 'PENDING', ...unclaimedMailWhere(new Date()) },
    // Erst die mit den wenigsten Versuchen, dann die ältesten. Nur nach Alter sortiert, griff
    // jeder Stapel wieder dieselben fehlgeschlagenen ältesten 20 – neuere Mails kamen nie dran.
    orderBy: [{ attempts: 'asc' }, { createdAt: 'asc' }],
    take: MAIL_QUEUE_BATCH_SIZE,
  });

  let sent = 0;
  let failed = 0;
  for (const mail of batch) {
    const outcome = await deliverRow(mail);
    if (outcome === 'sent') sent++;
    if (outcome === 'failed') failed++;
  }

  return { processed: batch.length, sent, failed };
}
