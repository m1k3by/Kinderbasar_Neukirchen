import { describe, it, expect, vi, beforeEach } from 'vitest';

const prismaMock = vi.hoisted(() => ({
  mailQueue: { findUnique: vi.fn(), findMany: vi.fn(), update: vi.fn(), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
}));
vi.mock('@/app/lib/prisma', () => ({ prisma: prismaMock }));

const sendMailMock = vi.hoisted(() => vi.fn());
vi.mock('@/app/lib/mail', () => ({ sendMail: sendMailMock }));

import { deliverMail, drainMailQueue } from '@/app/lib/mailQueue';

const zeile = {
  id: 'm1',
  to: 'a@b.de',
  subject: 'Betreff',
  html: '<p>hallo</p>',
  attempts: 0,
  status: 'PENDING',
};

describe('deliverMail', () => {
  beforeEach(() => vi.clearAllMocks());

  it('sendet und markiert die Zeile als SENT', async () => {
    prismaMock.mailQueue.findUnique.mockResolvedValue(zeile);
    await expect(deliverMail('m1')).resolves.toBe(true);
    expect(sendMailMock).toHaveBeenCalledWith('a@b.de', 'Betreff', '<p>hallo</p>');
    expect(prismaMock.mailQueue.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'm1' }, data: expect.objectContaining({ status: 'SENT' }) })
    );
  });

  it('rührt eine bereits versendete Zeile nicht an', async () => {
    // Sonst ginge dieselbe Mail zweimal raus, wenn zwischenzeitlich ein Stapellauf lief.
    prismaMock.mailQueue.findUnique.mockResolvedValue({ ...zeile, status: 'SENT' });
    await expect(deliverMail('m1')).resolves.toBe(false);
    expect(sendMailMock).not.toHaveBeenCalled();
    expect(prismaMock.mailQueue.update).not.toHaveBeenCalled();
  });

  it('wirft nicht, wenn SMTP scheitert – zählt den Versuch hoch und gibt die Zeile wieder frei', async () => {
    prismaMock.mailQueue.findUnique.mockResolvedValue(zeile);
    sendMailMock.mockRejectedValue(new Error('535 auth failed'));
    await expect(deliverMail('m1')).resolves.toBe(false);
    expect(prismaMock.mailQueue.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ attempts: 1, status: 'PENDING', lastError: '535 auth failed', sentAt: null }),
      })
    );
  });

  // Vor dem Senden wird die Zeile über sentAt belegt. Nur wer sie belegt, sendet: so sendet
  // weder ein paralleler Stapellauf noch ein späterer Lauf dieselbe Mail ein zweites Mal.
  it('belegt die Zeile vor dem Senden und sendet nicht, wenn ein anderer Lauf sie schon hat', async () => {
    prismaMock.mailQueue.findUnique.mockResolvedValue(zeile);
    prismaMock.mailQueue.updateMany.mockResolvedValueOnce({ count: 0 });
    await deliverMail('m1');
    expect(prismaMock.mailQueue.updateMany).toHaveBeenCalledWith({
      where: { id: 'm1', status: 'PENDING', OR: [{ sentAt: null }, { sentAt: { lt: expect.any(Date) } }] },
      data: { sentAt: expect.any(Date) },
    });
    expect(sendMailMock).not.toHaveBeenCalled();
  });

  // Bricht die Invocation während SMTP ab (Zeitlimit der Funktion), gibt niemand die Belegung
  // zurück. Ohne Ablauf bliebe die Mail für immer liegen, in keiner Liste sichtbar.
  it('eine Belegung, die älter als eine Stunde ist, gilt als frei', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-10T12:00:00.000Z') });
    try {
      prismaMock.mailQueue.findUnique.mockResolvedValue(zeile);
      sendMailMock.mockResolvedValue(undefined);
      await deliverMail('m1');
      expect(prismaMock.mailQueue.updateMany.mock.calls[0][0].where).toEqual({
        id: 'm1',
        status: 'PENDING',
        OR: [{ sentAt: null }, { sentAt: { lt: new Date('2026-10-10T11:00:00.000Z') } }],
      });
    } finally {
      vi.useRealTimers();
    }
  });

  // Scheitert nach dem Versand das Schreiben von SENT, ist die Mail trotzdem raus. Die Belegung
  // bleibt stehen: kein attempts+1 und keine Freigabe, sonst schickte der nächste Lauf sie
  // sofort noch einmal. Erst nach Ablauf der Belegung gilt die Zeile wieder als frei.
  it('Update-Fehler nach dem Versand gibt die Belegung nicht zurück', async () => {
    prismaMock.mailQueue.findUnique.mockResolvedValue(zeile);
    sendMailMock.mockResolvedValue(undefined);
    prismaMock.mailQueue.update.mockRejectedValueOnce(new Error('connection reset'));

    await expect(deliverMail('m1')).resolves.toBe(true);

    expect(sendMailMock).toHaveBeenCalledTimes(1);
    // Nur der eine Versuch, SENT zu schreiben – keine Rückgabe der Belegung (sentAt: null).
    expect(prismaMock.mailQueue.update).toHaveBeenCalledTimes(1);
    expect(prismaMock.mailQueue.update.mock.calls[0][0].data).toMatchObject({ status: 'SENT' });
  });

  it('markiert FAILED erst beim fünften Fehlversuch', async () => {
    prismaMock.mailQueue.findUnique.mockResolvedValue({ ...zeile, attempts: 4 });
    sendMailMock.mockRejectedValue(new Error('weg'));
    await deliverMail('m1');
    expect(prismaMock.mailQueue.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ attempts: 5, status: 'FAILED' }) })
    );
  });
});

describe('drainMailQueue', () => {
  beforeEach(() => vi.clearAllMocks());

  // FAILED entsteht erst bei MAIL_QUEUE_MAX_ATTEMPTS: einen FAILED-Zweig mit „Versuche
  // übrig" gibt es nicht. Eine belegte Zeile (sentAt gesetzt) wird erst nach Ablauf der
  // Belegung erneut gegriffen.
  it('holt nur freie PENDING-Zeilen, wenigste Versuche und älteste zuerst', async () => {
    prismaMock.mailQueue.findMany.mockResolvedValue([]);
    await drainMailQueue();
    expect(prismaMock.mailQueue.findMany).toHaveBeenCalledWith({
      where: { status: 'PENDING', OR: [{ sentAt: null }, { sentAt: { lt: expect.any(Date) } }] },
      // Wenigste Versuche zuerst: sonst greift jeder Stapel dieselben gescheiterten ältesten.
      orderBy: [{ attempts: 'asc' }, { createdAt: 'asc' }],
      take: 20,
    });
  });

  it('zählt Erfolge und Fehler getrennt', async () => {
    prismaMock.mailQueue.findMany.mockResolvedValue([zeile, { ...zeile, id: 'm2' }]);
    sendMailMock.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('weg'));
    expect(await drainMailQueue()).toEqual({ processed: 2, sent: 1, failed: 1 });
  });
});
