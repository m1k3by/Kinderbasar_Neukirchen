import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ─── Warteschlangen-Bibliothek mocken ────────────────────────────────────────
// Geprüft wird die Cron-Route: Autorisierung und Schleifensteuerung. Dass drainMailQueue()
// richtig versendet, deckt __tests__/lib/mailQueue.test.ts ab.
const drainMock = vi.hoisted(() => vi.fn());
vi.mock('@/app/lib/mailQueue', () => ({
  drainMailQueue: drainMock,
  MAIL_QUEUE_BATCH_SIZE: 20,
  MAIL_QUEUE_MAX_ATTEMPTS: 5,
}));

// Der Lauf raeumt zusaetzlich zwei Tabellen auf, die sonst unbegrenzt wachsen:
// das Fehlerprotokoll (app/lib/errorLog.ts, beschrieben bei jedem console.error) und die
// zugestellten Mails (MailQueue.html enthaelt den kompletten Mailtext samt Temp-Passwort).
const prismaMock = vi.hoisted(() => ({
  errorLog: { deleteMany: vi.fn() },
  mailQueue: { deleteMany: vi.fn() },
  chatLog: { deleteMany: vi.fn() },
}));
vi.mock('@/app/lib/prisma', () => ({ prisma: prismaMock }));

import { GET } from '@/app/api/cron/mail-queue/route';

const SECRET = 'geheim-und-lang-genug';

function makeRequest(token?: string) {
  return new Request('http://localhost/api/cron/mail-queue', {
    headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
  });
}

/** Ein voller Stapel signalisiert "da ist noch mehr", ein angebrochener das Ende. */
const vollerStapel = { processed: 20, sent: 20, failed: 0 };
const restStapel = { processed: 3, sent: 3, failed: 0 };

describe('GET /api/cron/mail-queue', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.errorLog.deleteMany.mockResolvedValue({ count: 0 });
    prismaMock.mailQueue.deleteMany.mockResolvedValue({ count: 0 });
    prismaMock.chatLog.deleteMany.mockResolvedValue({ count: 0 });
    process.env.CRON_SECRET = SECRET;
  });
  afterEach(() => {
    delete process.env.CRON_SECRET;
  });

  // ── Autorisierung ──────────────────────────────────────────────────────────
  // Hier ist der Statuscode nicht der ganze Vertrag: entscheidend ist, dass die
  // Warteschlange *nicht angefasst* wird. Ein offener Endpunkt, der SMTP auslöst, wäre
  // von außen als Mailversand missbrauchbar.
  it('ohne CRON_SECRET in der Umgebung: 503 und kein Versand', async () => {
    delete process.env.CRON_SECRET;
    const res = await GET(makeRequest(SECRET));
    expect(res.status).toBe(503);
    expect(drainMock).not.toHaveBeenCalled();
  });

  it('ohne Authorization-Header: 401 und kein Versand', async () => {
    const res = await GET(makeRequest());
    expect(res.status).toBe(401);
    expect(drainMock).not.toHaveBeenCalled();
  });

  it('mit falschem Geheimnis: 401 und kein Versand', async () => {
    const res = await GET(makeRequest('falsch'));
    expect(res.status).toBe(401);
    expect(drainMock).not.toHaveBeenCalled();
  });

  it('mit einem Präfix des richtigen Geheimnisses: 401', async () => {
    // Längenungleichheit muss vor timingSafeEqual abgefangen werden – sonst wirft es.
    const res = await GET(makeRequest(SECRET.slice(0, 5)));
    expect(res.status).toBe(401);
    expect(drainMock).not.toHaveBeenCalled();
  });

  // ── Schleifensteuerung ─────────────────────────────────────────────────────
  it('hört auf, sobald ein angebrochener Stapel kommt', async () => {
    drainMock.mockResolvedValue(restStapel);
    const res = await GET(makeRequest(SECRET));
    expect(res.status).toBe(200);
    expect(drainMock).toHaveBeenCalledTimes(1);
    expect(await res.json()).toMatchObject({ processed: 3, sent: 3, failed: 0 });
  });

  it('holt weitere Stapel, solange volle zurückkommen, und summiert sie', async () => {
    // Der Rückstand vom 26.08.2026 waren 36 Zeilen bei Stapelgröße 20 – ein einzelner
    // Durchgang hätte ihn nicht abgearbeitet, und der nächste Lauf kommt erst am Folgetag.
    drainMock
      .mockResolvedValueOnce(vollerStapel)
      .mockResolvedValueOnce({ processed: 16, sent: 15, failed: 1 });

    const res = await GET(makeRequest(SECRET));

    expect(drainMock).toHaveBeenCalledTimes(2);
    expect(await res.json()).toMatchObject({ processed: 36, sent: 35, failed: 1 });
  });

  it('bricht ab, wenn ein voller Stapel keinen einzigen Erfolg hatte (SMTP gestört)', async () => {
    // Weitermachen griffe dieselben Mails erneut: fünf Durchgänge in Sekunden = fünf
    // Versuche = FAILED nach einem einzigen Lauf.
    drainMock.mockResolvedValue({ processed: 20, sent: 0, failed: 20 });
    const res = await GET(makeRequest(SECRET));
    expect(drainMock).toHaveBeenCalledTimes(1);
    expect(await res.json()).toMatchObject({ processed: 20, sent: 0, failed: 20 });
  });

  it('läuft nicht endlos, wenn immer volle Stapel zurückkommen', async () => {
    drainMock.mockResolvedValue(vollerStapel);
    const res = await GET(makeRequest(SECRET));
    expect(res.status).toBe(200);
    expect(drainMock).toHaveBeenCalledTimes(5); // MAX_BATCHES
  });

  it('meldet 500, wenn der Stapellauf wirft', async () => {
    drainMock.mockRejectedValue(new Error('SMTP kaputt'));
    const res = await GET(makeRequest(SECRET));
    expect(res.status).toBe(500);
  });

  // Ein Fehler im Versand darf das Aufräumen nicht mitnehmen: sonst bleiben zugestellte
  // Mails samt Temp-Passwort liegen, solange der Versand scheitert.
  it('räumt auch auf, wenn der Stapellauf wirft', async () => {
    drainMock.mockRejectedValue(new Error('SMTP kaputt'));
    const res = await GET(makeRequest(SECRET));
    expect(res.status).toBe(500);
    expect(prismaMock.errorLog.deleteMany).toHaveBeenCalledTimes(1);
    expect(prismaMock.mailQueue.deleteMany).toHaveBeenCalledTimes(1);
    expect(prismaMock.chatLog.deleteMany).toHaveBeenCalledTimes(1);
  });
});

// Ohne diesen Lauf gibt es keinen Aufraeumer: ErrorLog waechst mit jedem erfassten Fehler.
// Ein deleteMany ohne where-Klausel wuerde dabei genauso 200 liefern – und alles loeschen.
describe('GET /api/cron/mail-queue – Aufräumen des Fehlerprotokolls', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.errorLog.deleteMany.mockResolvedValue({ count: 4 });
    prismaMock.mailQueue.deleteMany.mockResolvedValue({ count: 0 });
    prismaMock.chatLog.deleteMany.mockResolvedValue({ count: 0 });
    drainMock.mockResolvedValue(restStapel);
    process.env.CRON_SECRET = SECRET;
  });
  afterEach(() => {
    delete process.env.CRON_SECRET;
  });

  it('löscht Einträge, die älter als 30 Tage sind – und nur die', async () => {
    const res = await GET(makeRequest(SECRET));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ prunedErrors: 4 });

    const where = prismaMock.errorLog.deleteMany.mock.calls[0][0].where;
    const cutoff: Date = where.createdAt.lt;
    const alterInTagen = (Date.now() - cutoff.getTime()) / (24 * 60 * 60 * 1000);
    expect(alterInTagen).toBeCloseTo(30, 1);
  });

  it('räumt nicht auf, wenn die Autorisierung fehlschlägt', async () => {
    const res = await GET(makeRequest('falsch'));
    expect(res.status).toBe(401);
    expect(prismaMock.errorLog.deleteMany).not.toHaveBeenCalled();
  });
});

// MailQueue.html enthaelt den vollstaendigen Mailtext, bei Registrierungen also das
// Temp-Passwort im Klartext. Ohne Aufraeumer bleibt das unbegrenzt liegen und wandert in
// jede Sicherung (/api/admin/backup) mit hinaus.
describe('GET /api/cron/mail-queue – Aufräumen zugestellter Mails', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.errorLog.deleteMany.mockResolvedValue({ count: 0 });
    prismaMock.mailQueue.deleteMany.mockResolvedValue({ count: 7 });
    prismaMock.chatLog.deleteMany.mockResolvedValue({ count: 0 });
    drainMock.mockResolvedValue(restStapel);
    process.env.CRON_SECRET = SECRET;
  });
  afterEach(() => {
    delete process.env.CRON_SECRET;
  });

  it('löscht ausschließlich zugestellte Mails, die älter als 30 Tage sind', async () => {
    const res = await GET(makeRequest(SECRET));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ prunedMails: 7 });

    const where = prismaMock.mailQueue.deleteMany.mock.calls[0][0].where;

    // Der Status im where ist der eigentliche Vertrag, nicht der Statuscode:
    //  - PENDING ist eine Mail, auf die noch jemand wartet.
    //  - FAILED ist der Beleg, dass eine Mail nicht ankam, und die Grundlage zum Nachsenden.
    // Ein deleteMany ohne diesen Filter loescht beides und liefert genauso 200.
    expect(where.status).toBe('SENT');

    const alterInTagen = (Date.now() - where.createdAt.lt.getTime()) / (24 * 60 * 60 * 1000);
    expect(alterInTagen).toBeCloseTo(30, 1);
  });

  it('räumt nicht auf, wenn die Autorisierung fehlschlägt', async () => {
    const res = await GET(makeRequest('falsch'));
    expect(res.status).toBe(401);
    expect(prismaMock.mailQueue.deleteMany).not.toHaveBeenCalled();
  });
});

// Jede Frage an den Hilfe-Assistenten schreibt eine ChatLog-Zeile. Ohne Aufräumer wächst die
// Tabelle ohne Grenze und geht mit in jede Sicherung.
describe('GET /api/cron/mail-queue – Aufräumen des Chat-Protokolls', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.errorLog.deleteMany.mockResolvedValue({ count: 0 });
    prismaMock.mailQueue.deleteMany.mockResolvedValue({ count: 0 });
    prismaMock.chatLog.deleteMany.mockResolvedValue({ count: 9 });
    drainMock.mockResolvedValue(restStapel);
    process.env.CRON_SECRET = SECRET;
  });
  afterEach(() => {
    delete process.env.CRON_SECRET;
  });

  it('löscht Chat-Einträge, die älter als 365 Tage sind – und nur die', async () => {
    const now = Date.UTC(2026, 11, 1, 3, 0, 0);
    const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(now);
    const res = await GET(makeRequest(SECRET));
    dateNowSpy.mockRestore();

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ prunedChatLogs: 9 });
    expect(prismaMock.chatLog.deleteMany).toHaveBeenCalledWith({
      where: { createdAt: { lt: new Date(now - 365 * 24 * 60 * 60 * 1000) } },
    });
  });

  it('räumt nicht auf, wenn die Autorisierung fehlschlägt', async () => {
    const res = await GET(makeRequest('falsch'));
    expect(res.status).toBe(401);
    expect(prismaMock.chatLog.deleteMany).not.toHaveBeenCalled();
  });
});
