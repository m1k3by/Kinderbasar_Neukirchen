import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/** ESC-Byte, aus dem die ANSI-Codes des Dev-Servers bestehen. */
const ESC = String.fromCharCode(27);

const prismaMock = vi.hoisted(() => ({
  errorLog: { create: vi.fn(), count: vi.fn(), update: vi.fn() },
  mailQueue: { create: vi.fn() },
}));
vi.mock('@/app/lib/prisma', () => ({ prisma: prismaMock }));

const deliverMailMock = vi.hoisted(() => vi.fn());
vi.mock('@/app/lib/mailQueue', () => ({ deliverMail: deliverMailMock }));

/**
 * `after()` hält die Serverless-Invocation offen, bis der Rückruf durch ist. Der Mock führt
 * ihn sofort aus – das entspricht dem Fall „Request-Kontext vorhanden".
 */
const afterMock = vi.hoisted(() => vi.fn((fn: () => unknown) => { fn(); }));
vi.mock('next/server', () => ({ after: afterMock }));

const realConsoleError = console.error;

/**
 * Frische Modulinstanz mit einer bekannten `console.error`-Ausgabe.
 *
 * Wichtig: errorLog.ts merkt sich die *ungepatchte* Ausgabe beim Laden des Moduls, nicht
 * beim Aufruf von installErrorLogger(). Der Ersatz muss also vor dem Import stehen – sonst
 * merkt sich eine zweite Instanz den Patch der ersten und ruft sich gegenseitig auf.
 */
async function load() {
  const original = vi.fn();
  console.error = original as unknown as typeof console.error;
  vi.resetModules();
  const mod = await import('@/app/lib/errorLog');
  return { mod, original };
}

beforeEach(() => {
  vi.clearAllMocks();
  afterMock.mockImplementation((fn: () => unknown) => { fn(); });
  console.error = realConsoleError;
  delete process.env.ADMIN_ALERT_EMAIL;
  prismaMock.errorLog.create.mockResolvedValue({ id: 'err-1' });
  prismaMock.errorLog.count.mockResolvedValue(0);
  prismaMock.errorLog.update.mockResolvedValue({ id: 'err-1' });
  prismaMock.mailQueue.create.mockResolvedValue({ id: 'mail-1' });
});

afterEach(() => {
  console.error = realConsoleError;
});

describe('parseConsoleErrorArgs', () => {
  it('splits the route prefix off the convention used in app/api/**', async () => {
    const { mod } = await load();
    const err = new Error('boom');
    const parsed = mod.parseConsoleErrorArgs(['GET /api/basars error:', err]);

    expect(parsed.route).toBe('GET /api/basars');
    expect(parsed.message).toContain('boom');
    expect(parsed.stack).toBe(err.stack);
  });

  it('keeps the message when the call does not follow the convention', async () => {
    const { mod } = await load();
    const parsed = mod.parseConsoleErrorArgs(['irgendwas ist kaputt']);

    expect(parsed.route).toBeNull();
    expect(parsed.message).toBe('irgendwas ist kaputt');
    expect(parsed.stack).toBeNull();
  });

  it('survives values that cannot be serialised', async () => {
    const { mod } = await load();
    const circular: Record<string, unknown> = {};
    circular.self = circular;

    const parsed = mod.parseConsoleErrorArgs(['kaputt:', null, undefined, circular]);

    expect(parsed.message).toContain('null');
    expect(parsed.message).toContain('undefined');
    expect(parsed.message).toContain('[object Object]');
  });

  it('serialises objects instead of dropping them', async () => {
    const { mod } = await load();
    const parsed = mod.parseConsoleErrorArgs(['[MAIL-QUEUE] Send failed:', { id: 'mail-9' }]);

    expect(parsed.route).toBe('[MAIL-QUEUE] Send failed');
    expect(parsed.message).toContain('mail-9');
  });
});

describe('recordError', () => {
  it('writes the row and clips message and stack to the column lengths', async () => {
    const { mod } = await load();
    await mod.recordError({
      source: 'SERVER',
      message: 'x'.repeat(600),
      stack: 'y'.repeat(5000),
      route: 'r'.repeat(300),
      userAgent: 'u'.repeat(400),
    });

    const data = prismaMock.errorLog.create.mock.calls[0][0].data;
    expect(data.source).toBe('SERVER');
    expect(data.message).toHaveLength(500);
    expect(data.stack).toHaveLength(4000);
    expect(data.route).toHaveLength(200);
    expect(data.userAgent).toHaveLength(300);
  });

  it('keeps the seller of a client-side error', async () => {
    const { mod } = await load();
    await mod.recordError({ source: 'CLIENT', message: 'kaputt', sellerId: 1234, role: 'seller' });

    expect(prismaMock.errorLog.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ sellerId: 1234, role: 'seller' }) })
    );
  });

  it('ignores an empty message instead of writing a useless row', async () => {
    const { mod } = await load();
    await mod.recordError({ source: 'CLIENT', message: '   ' });

    expect(prismaMock.errorLog.create).not.toHaveBeenCalled();
  });

  it('never throws when the database write fails', async () => {
    const { mod, original } = await load();
    prismaMock.errorLog.create.mockRejectedValue(new Error('db weg'));

    await expect(mod.recordError({ source: 'SERVER', message: 'kaputt' })).resolves.toBeUndefined();
    expect(original).toHaveBeenCalledWith(
      '[ERRORLOG] Fehler konnte nicht gespeichert werden:',
      expect.any(Error)
    );
  });

  it('sends an alert mail via the existing queue and marks the row as alerted', async () => {
    process.env.ADMIN_ALERT_EMAIL = 'admin@example.de';
    const { mod } = await load();
    await mod.recordError({ source: 'SERVER', message: 'kaputt', route: 'GET /api/basars' });

    expect(prismaMock.errorLog.update).toHaveBeenCalledWith({
      where: { id: 'err-1' },
      data: { alerted: true },
    });
    expect(prismaMock.mailQueue.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ to: 'admin@example.de' }) })
    );
    expect(prismaMock.mailQueue.create.mock.calls[0][0].data.html).toContain('GET /api/basars');
    expect(deliverMailMock).toHaveBeenCalledWith('mail-1');
  });

  it('names the affected seller in the alert mail for a browser error', async () => {
    process.env.ADMIN_ALERT_EMAIL = 'admin@example.de';
    process.env.NEXT_PUBLIC_BASE_URL = 'https://basar.example';
    const { mod } = await load();
    await mod.recordError({ source: 'CLIENT', message: 'kaputt', sellerId: 1234 });

    const html = prismaMock.mailQueue.create.mock.calls[0][0].data.html;
    expect(html).toContain('1234');
    expect(html).toContain('im Browser eines Nutzers');
    expect(html).toContain('https://basar.example/admin/logs');
    delete process.env.NEXT_PUBLIC_BASE_URL;
  });

  it('maskiert HTML aus Meldung und Stelle – POST /api/errors steht ohne Anmeldung offen', async () => {
    process.env.ADMIN_ALERT_EMAIL = 'admin@example.de';
    const { mod } = await load();
    await mod.recordError({
      source: 'CLIENT',
      message: '<a href="https://evil.example">Hier anmelden</a>',
      route: '/login"><img src=x>',
    });

    const html: string = prismaMock.mailQueue.create.mock.calls[0][0].data.html;
    expect(html).not.toContain('<a href="https://evil.example">');
    expect(html).not.toContain('<img');
    expect(html).toContain('&#60;a href=&#34;https://evil.example&#34;&#62;Hier anmelden&#60;/a&#62;');
  });

  it('sends no second mail while one went out within the last hour', async () => {
    process.env.ADMIN_ALERT_EMAIL = 'admin@example.de';
    prismaMock.errorLog.count.mockResolvedValue(1);
    const { mod } = await load();
    await mod.recordError({ source: 'SERVER', message: 'kaputt' });

    expect(prismaMock.errorLog.create).toHaveBeenCalled();
    expect(prismaMock.mailQueue.create).not.toHaveBeenCalled();
    expect(prismaMock.errorLog.update).not.toHaveBeenCalled();
  });

  // POST /api/errors steht offen. Zählte das Fenster über alle Quellen, verbrauchte ein
  // anonymer Browserfehler den einzigen Alarm der Stunde, und ein echter Serverfehler danach
  // bliebe stumm.
  it('ein CLIENT-Alarm in der letzten Stunde unterdrückt keinen SERVER-Alarm', async () => {
    process.env.ADMIN_ALERT_EMAIL = 'admin@example.de';
    prismaMock.errorLog.count.mockImplementation(async ({ where }: { where: { source?: string } }) =>
      where.source === 'SERVER' ? 0 : 1
    );
    const { mod } = await load();

    await mod.recordError({ source: 'SERVER', message: 'kaputt' });

    expect(prismaMock.errorLog.count).toHaveBeenCalledWith({
      where: { source: 'SERVER', route: null, alerted: true, createdAt: { gte: expect.any(Date) } },
    });
    expect(prismaMock.mailQueue.create).toHaveBeenCalledTimes(1);
    expect(prismaMock.mailQueue.create.mock.calls[0][0].data.html).toContain(
      'Weitere Fehler an dieser Stelle lösen in der nächsten Stunde keine zusätzliche Mail aus.'
    );
  });

  // Einen Fehlversuch am Admin-Login kann jeder auslösen. Zählte das Fenster über alle
  // Serverfehler, hielte eine Anfrage pro Stunde jeden anderen Serveralarm stumm.
  it('ein SERVER-Alarm an einer Stelle unterdrückt den Alarm an einer anderen Stelle nicht', async () => {
    process.env.ADMIN_ALERT_EMAIL = 'admin@example.de';
    prismaMock.errorLog.count.mockImplementation(async ({ where }: { where: { route?: string | null } }) =>
      where.route === 'POST /api/login admin' ? 1 : 0
    );
    const { mod } = await load();

    await mod.recordError({ source: 'SERVER', route: 'POST /api/login admin', message: 'Admin-Anmeldung mit falschem Passwort' });
    expect(prismaMock.mailQueue.create).not.toHaveBeenCalled();

    await mod.recordError({ source: 'SERVER', route: 'POST /api/basars/[id]/sales', message: 'kaputt' });
    expect(prismaMock.mailQueue.create).toHaveBeenCalledTimes(1);
  });

  // Die Stelle einer Browsermeldung bestimmt der Melder: je Stelle gezählt, löste jede neue
  // erfundene Stelle eine Mail aus.
  it('CLIENT zählt je Quelle, nicht je Stelle', async () => {
    process.env.ADMIN_ALERT_EMAIL = 'admin@example.de';
    const { mod } = await load();

    await mod.recordError({ source: 'CLIENT', route: '/erfunden-1', message: 'kaputt' });

    expect(prismaMock.errorLog.count).toHaveBeenCalledWith({
      where: { source: 'CLIENT', alerted: true, createdAt: { gte: expect.any(Date) } },
    });
  });

  it('logs without mailing when ADMIN_ALERT_EMAIL is not configured', async () => {
    const { mod } = await load();
    await mod.recordError({ source: 'SERVER', message: 'kaputt' });

    expect(prismaMock.errorLog.create).toHaveBeenCalled();
    expect(prismaMock.mailQueue.create).not.toHaveBeenCalled();
  });

  // Offene Routen erzeugen Fehlerzeilen. Ohne Obergrenze füllt eine Flut die Datenbank, an
  // der auch die Kasse hängt.
  it('schreibt je Quelle höchstens MAX_ROWS_PER_MINUTE Zeilen pro Minute und meldet den Rest nur im Log', async () => {
    const { mod, original } = await load();

    for (let i = 0; i <= mod.MAX_ROWS_PER_MINUTE; i++) {
      await mod.recordError({ source: 'CLIENT', message: `kaputt ${i}` });
    }

    expect(prismaMock.errorLog.create).toHaveBeenCalledTimes(mod.MAX_ROWS_PER_MINUTE);
    expect(original).toHaveBeenCalledWith(
      `[ERRORLOG] Mehr als ${mod.MAX_ROWS_PER_MINUTE} Zeilen pro Minute aus CLIENT, Zeile verworfen:`,
      `kaputt ${mod.MAX_ROWS_PER_MINUTE}`
    );
  });

  it('eine CLIENT-Flut verbraucht die Obergrenze für SERVER-Zeilen nicht', async () => {
    const { mod } = await load();
    for (let i = 0; i <= mod.MAX_ROWS_PER_MINUTE; i++) {
      await mod.recordError({ source: 'CLIENT', message: 'flut' });
    }
    prismaMock.errorLog.create.mockClear();

    await mod.recordError({ source: 'SERVER', message: 'echter Fehler' });

    expect(prismaMock.errorLog.create).toHaveBeenCalledTimes(1);
    expect(prismaMock.errorLog.create.mock.calls[0][0].data).toMatchObject({ source: 'SERVER', message: 'echter Fehler' });
  });
});

describe('installErrorLogger', () => {
  it('forwards to the original output and records the error', async () => {
    const { mod, original } = await load();
    mod.installErrorLogger();

    const err = new Error('boom');
    console.error('GET /api/basars error:', err);

    expect(original).toHaveBeenCalledWith('GET /api/basars error:', err);
    await vi.waitFor(() => expect(prismaMock.errorLog.create).toHaveBeenCalled());

    const data = prismaMock.errorLog.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ source: 'SERVER', route: 'GET /api/basars', stack: err.stack });
    expect(data.message).toContain('boom');
  });

  it('ignores prisma’s own warnings', async () => {
    const { mod, original } = await load();
    mod.installErrorLogger();

    console.error('prisma:warn', 'langsame Abfrage');

    expect(original).toHaveBeenCalled();
    await new Promise((resolve) => setImmediate(resolve));
    expect(prismaMock.errorLog.create).not.toHaveBeenCalled();
  });

  it('does not loop when the write itself fails', async () => {
    prismaMock.errorLog.create.mockRejectedValue(new Error('db weg'));
    const { mod } = await load();
    mod.installErrorLogger();

    console.error('GET /api/basars error:', new Error('boom'));

    await vi.waitFor(() => expect(prismaMock.errorLog.create).toHaveBeenCalled());
    await new Promise((resolve) => setImmediate(resolve));
    expect(prismaMock.errorLog.create).toHaveBeenCalledTimes(1);
  });

  /**
   * Der Kern des Ausfalls vom 06.09.2026: der Schreibvorgang lief als freischwebendes Promise.
   * `console.error` steht fast immer im catch-Block direkt vor dem `return` – auf Vercel fror
   * die Invocation nach der Antwort ein, während der Insert noch unterwegs war. Ergebnis: null
   * SERVER-Zeilen in der Tabelle, obwohl der Abgriff selbst funktionierte. `after()` hält die
   * Invocation offen; ohne diesen Aufruf ist die Zeile in Produktion wieder verloren.
   */
  it('hands the write to after() so the invocation stays alive until it is done', async () => {
    const { mod } = await load();
    mod.installErrorLogger();

    console.error('GET /api/basars error:', new Error('boom'));

    expect(afterMock).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(prismaMock.errorLog.create).toHaveBeenCalled());
  });

  it('still writes when there is no request scope and after() throws', async () => {
    const { mod } = await load();
    mod.installErrorLogger();
    afterMock.mockImplementation(() => {
      throw new Error('`after()` was called outside a request scope');
    });

    console.error('Serverstart error:', new Error('boom'));

    await vi.waitFor(() => expect(prismaMock.errorLog.create).toHaveBeenCalled());
  });

  it('patches only once', async () => {
    const { mod } = await load();
    mod.installErrorLogger();
    const patched = console.error;
    mod.installErrorLogger();

    expect(console.error).toBe(patched);
  });
});

describe('installErrorLogger – Dev-Spiegelung der Browser-Konsole', () => {
  it('ignores browser logs that the Next dev server mirrors into the terminal', async () => {
    const { mod, original } = await load();
    mod.installErrorLogger();

    // Wortlaut des Dev-Servers, inklusive ANSI-Farbcodes um das Präfix.
    console.error(
      `${ESC}[36m[browser]${ESC}[39m Failed to fetch RSC payload for http://localhost:3000/seller/basars/abc.`
    );

    expect(original).toHaveBeenCalled();
    await new Promise((resolve) => setImmediate(resolve));
    expect(prismaMock.errorLog.create).not.toHaveBeenCalled();
  });
});
