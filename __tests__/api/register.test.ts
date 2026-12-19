import { describe, it, expect, vi, beforeEach } from 'vitest';
import { adminToken } from '../helpers/tokens';

// ─── next/headers mock (getAuth reads the token via next/headers cookies()) ──
const cookiesGetMock = vi.hoisted(() => vi.fn());
vi.mock('next/headers', () => ({
  cookies: vi.fn(() => Promise.resolve({ get: cookiesGetMock })),
}));

// ─── Mock rateLimit ───────────────────────────────────────────────────────────
const rateLimitMock = vi.hoisted(() => vi.fn().mockResolvedValue(true));
vi.mock('@/app/lib/rateLimit', () => ({ rateLimit: rateLimitMock }));

// ─── Mock Prisma ──────────────────────────────────────────────────────────────
// Registration is basar-independent: it only ever touches Seller/SellerIdCounter/MailQueue.
// Basar participation is a separate step (PUT /api/basars/[id]/participation).
const prismaMock = vi.hoisted(() => ({
  // findMany ist bewusst gemockt, obwohl die Route es nicht mehr aufruft: Der Test unten
  // hält damit fest, dass die alte O(n)-Scanlogik ("alle vorhandenen IDs laden und die erste
  // Lücke suchen") nicht zurückkehrt.
  seller: { findUnique: vi.fn(), create: vi.fn(), findMany: vi.fn() },
  mailQueue: { create: vi.fn() },
  $queryRaw: vi.fn(),
  $executeRaw: vi.fn(),
}));
vi.mock('@/app/lib/prisma', () => ({ prisma: prismaMock }));

// ─── Mock QR/barcode ─────────────────────────────────────────────────────────
const generateQRMock = vi.hoisted(() => vi.fn().mockResolvedValue('data:image/png;base64,qr'));
const generateBarcodeMock = vi.hoisted(() => vi.fn().mockResolvedValue('data:image/png;base64,bc'));
vi.mock('@/app/lib/qr', () => ({ generateQR: generateQRMock, generateBarcode: generateBarcodeMock }));

// ─── Mock bcrypt ──────────────────────────────────────────────────────────────
const bcryptHashMock = vi.hoisted(() => vi.fn().mockResolvedValue('$2b$10$hashedpassword'));
vi.mock('bcrypt', () => ({ default: { hash: bcryptHashMock } }));

import { POST } from '@/app/api/register/route';

// Helper to create a proper NextRequest-like object with cookies.get
function makeNextRequest(body: object, token?: string) {
  const req = {
    headers: new Headers({
      'Content-Type': 'application/json',
      'x-forwarded-for': '127.0.0.1',
    }),
    cookies: {
      get: (name: string) =>
        name === 'token' && token ? { value: token } : undefined,
    },
    json: () => Promise.resolve(body),
  } as any;
  return req;
}

// allocateSellerId() setzt `prisma.$queryRaw\`UPDATE "SellerIdCounter" ... RETURNING\`` ab.
// Kommt nichts zurück, wird die Zählerzeile per $executeRaw nachgesät und genau einmal erneut
// versucht. Erst wenn auch der zweite Lauf leer bleibt, ist der Bereich wirklich erschöpft.
//
// `id: null` heißt hier deshalb ausdrücklich "beide Läufe leer" und nicht bloß "irgendein
// leeres Ergebnis" – die frühere Fassung dieses Helpers deutete ein einzelnes leeres Ergebnis
// als "Bereich erschöpft" und hat damit denselben Denkfehler kodiert wie der Produktivcode.
// Die leere Zählertabelle sah dadurch im Test korrekt aus und blockierte produktiv jede
// Registrierung mit der Falschmeldung "Alle Verkäufer-IDs sind vergeben".
function mockAllocateSellerId(id: number | null) {
  prismaMock.$executeRaw.mockResolvedValue(1);
  prismaMock.$queryRaw.mockResolvedValue(id === null ? [] : [{ allocated: id }]);
}

/**
 * SQL-Text eines getaggten Template-Aufrufs, normalisiert auf einfache Leerzeichen.
 * Damit prüfen die Tests, *welche* Anweisung abgesetzt wurde, statt nur zu zählen –
 * sonst könnte ein Mock erneut unbemerkt eine falsche Annahme über die Datenbank festschreiben.
 */
function sqlOf(mock: { mock: { calls: unknown[][] } }, callIndex: number): string {
  const strings = mock.mock.calls[callIndex][0] as string[];
  return strings.join(' ? ').replace(/\s+/g, ' ').trim();
}

const validBody = { email: 'test@example.com', firstName: 'Max', lastName: 'Muster' };
const createdSeller = { sellerId: 1010, email: 'test@example.com', firstName: 'Max', lastName: 'Muster', isEmployee: false, qrCode: 'data:image/png;base64,qr', barcode: 'data:image/png;base64,bc', password: '$2b$10$hash' };

describe('POST /api/register', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    rateLimitMock.mockResolvedValue(true);
    cookiesGetMock.mockReturnValue(undefined);
    bcryptHashMock.mockResolvedValue('$2b$10$hashedpassword');
    generateQRMock.mockResolvedValue('data:image/png;base64,qr');
    generateBarcodeMock.mockResolvedValue('data:image/png;base64,bc');
    prismaMock.mailQueue.create.mockResolvedValue({});
    mockAllocateSellerId(1000);
  });

  it('returns 400 when fields are missing', async () => {
    const res = await POST(makeNextRequest({ email: 'test@example.com' }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/Pflichtfelder/i);
  });

  it('returns 400 for invalid email format', async () => {
    const res = await POST(makeNextRequest({ email: 'notanemail', firstName: 'Max', lastName: 'Muster' }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/E-Mail/i);
  });

  it('returns 429 when rate limit exceeded', async () => {
    rateLimitMock.mockResolvedValue(false);
    const res = await POST(makeNextRequest(validBody));
    expect(res.status).toBe(429);
  });

  it('returns 400 when email already exists', async () => {
    prismaMock.seller.findUnique.mockResolvedValue({ sellerId: 1234, email: 'test@example.com' });
    const res = await POST(makeNextRequest(validBody));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/bereits registriert/i);
  });

  it('creates seller successfully and returns 200', async () => {
    prismaMock.seller.findUnique.mockResolvedValue(null); // email not found
    prismaMock.seller.create.mockResolvedValue(createdSeller);
    const res = await POST(makeNextRequest(validBody));
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.sellerId).toBe(1000); // allocateSellerId() resolves to the mocked 1000
  });

  // Leerzeichen aus Copy&Paste/Autofill dürfen nicht in die Datenbank gelangen: " a@b.de "
  // wird gespeichert, der spätere Login sendet "a@b.de" und findet die Zeile nicht mehr.
  it('trims surrounding whitespace from email and names before storing', async () => {
    prismaMock.seller.findUnique.mockResolvedValue(null);
    prismaMock.seller.create.mockResolvedValue(createdSeller);
    const res = await POST(makeNextRequest({ email: '  Test@Example.com \n', firstName: ' Max ', lastName: ' Muster ' }));
    expect(res.status).toBe(200);
    expect(prismaMock.seller.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ email: 'test@example.com', firstName: 'Max', lastName: 'Muster' }),
      })
    );
    // Auch die Eindeutigkeitsprüfung muss auf der getrimmten Adresse laufen, sonst legt
    // " a@b.de " eine zweite Zeile neben dem bestehenden "a@b.de" an.
    expect(prismaMock.seller.findUnique).toHaveBeenCalledWith({ where: { email: 'test@example.com' } });
  });

  it('rejects whitespace-only names as missing fields', async () => {
    const res = await POST(makeNextRequest({ email: 'test@example.com', firstName: '   ', lastName: 'Muster' }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/Pflichtfelder/i);
  });

  it('maskiert die Mailadresse im Mail-HTML', async () => {
    prismaMock.seller.findUnique.mockResolvedValue(null);
    prismaMock.seller.create.mockResolvedValue(createdSeller);

    const res = await POST(makeNextRequest({ email: '<i>x</i>@example.com', firstName: 'Max', lastName: 'Muster' }));

    expect(res.status).toBe(200);
    const html = prismaMock.mailQueue.create.mock.calls[0][0].data.html as string;
    expect(html).toContain('&#60;i&#62;x&#60;/i&#62;@example.com');
    expect(html).not.toContain('<i>');
  });

  it.each([
    ['Vorname', { firstName: 'a'.repeat(61), lastName: 'Muster' }],
    ['Nachname', { firstName: 'Max', lastName: 'b'.repeat(61) }],
  ])('%s über 60 Zeichen → 400, nichts angelegt', async (_name, names) => {
    prismaMock.seller.findUnique.mockResolvedValue(null);

    const res = await POST(makeNextRequest({ email: 'test@example.com', ...names }));

    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('Vor- und Nachname dürfen höchstens 60 Zeichen lang sein');
    expect(prismaMock.seller.create).not.toHaveBeenCalled();
  });

  it('Namen mit genau 60 Zeichen werden angenommen', async () => {
    prismaMock.seller.findUnique.mockResolvedValue(null);
    prismaMock.seller.create.mockResolvedValue(createdSeller);

    const res = await POST(makeNextRequest({ email: 'test@example.com', firstName: 'a'.repeat(60), lastName: 'b'.repeat(60) }));

    expect(res.status).toBe(200);
  });

  it('registration has no notion of a basar at all – no basar/basarSeller lookups happen', async () => {
    prismaMock.seller.findUnique.mockResolvedValue(null);
    prismaMock.seller.create.mockResolvedValue(createdSeller);
    const res = await POST(makeNextRequest({ ...validBody, basarId: 'some-basar' }));
    expect(res.status).toBe(200);
    // A basarId in the body is simply ignored – it plays no role in registration anymore.
    expect(prismaMock.seller.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.not.objectContaining({ basarId: expect.anything() }) })
    );
  });

  it('is available for a non-admin at any time (no registration window of any kind)', async () => {
    prismaMock.seller.findUnique.mockResolvedValue(null);
    prismaMock.seller.create.mockResolvedValue(createdSeller);
    const res = await POST(makeNextRequest(validBody));
    expect(res.status).toBe(200);
  });

  it('enqueues the confirmation email in MailQueue instead of sending it synchronously', async () => {
    prismaMock.seller.findUnique.mockResolvedValue(null);
    prismaMock.seller.create.mockResolvedValue(createdSeller);
    await POST(makeNextRequest(validBody));
    expect(prismaMock.mailQueue.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          to: 'test@example.com',
          subject: expect.stringContaining('Registrierung'),
          html: expect.any(String),
        }),
      })
    );
    // status isn't set explicitly by the route – it defaults to PENDING at the schema level.
    const enqueueCallData = prismaMock.mailQueue.create.mock.calls[0][0].data;
    expect(enqueueCallData.status).toBeUndefined();
  });

  it('the confirmation email does not mention delivery/pickup logistics (that moved to basar participation)', async () => {
    prismaMock.seller.findUnique.mockResolvedValue(null);
    prismaMock.seller.create.mockResolvedValue(createdSeller);
    await POST(makeNextRequest(validBody));
    const html = prismaMock.mailQueue.create.mock.calls[0][0].data.html as string;
    expect(html).not.toMatch(/Anlieferung/i);
    expect(html).not.toMatch(/Abholung/i);
  });

  // Der Anhang "Generelle_Verkäuferinformationen.jpeg" wurde am 26.08.2026 entfernt. Er hing
  // als absoluter Pfad in der Warteschlange und war der einzige Grund, warum überhaupt Zeilen
  // mit attempts>0 entstanden (ENOENT, wenn die zustellende Invocation eine andere war als die
  // einreihende). Ohne Anhang gibt es diese Fehlerklasse hier nicht mehr.
  it('the confirmation email carries no attachment', async () => {
    prismaMock.seller.findUnique.mockResolvedValue(null);
    prismaMock.seller.create.mockResolvedValue(createdSeller);
    await POST(makeNextRequest(validBody));
    const data = prismaMock.mailQueue.create.mock.calls[0][0].data;
    expect(data.attachmentsJson).toBeUndefined();
    expect(data.html as string).not.toMatch(/Anhang|Verkäuferinformationen/i);
  });

  it('registration still succeeds (200) even if enqueueing the confirmation email fails', async () => {
    prismaMock.seller.findUnique.mockResolvedValue(null);
    prismaMock.seller.create.mockResolvedValue(createdSeller);
    prismaMock.mailQueue.create.mockRejectedValue(new Error('DB down'));
    const res = await POST(makeNextRequest(validBody));
    expect(res.status).toBe(200);
    expect((await res.json()).sellerId).toBe(1000);
  });

  it('admin can bypass rate limit', async () => {
    rateLimitMock.mockResolvedValue(false); // rate limit would block, but admin bypasses
    prismaMock.seller.findUnique.mockResolvedValue(null);
    prismaMock.seller.create.mockResolvedValue(createdSeller);
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    const res = await POST(makeNextRequest(validBody, adminToken()));
    expect(res.status).toBe(200);
  });

  // console.error schreibt in Produktion eine ErrorLog-Zeile. Eine offene Route darf das für
  // kaputte Eingaben nicht tun, sonst füllt jeder anonyme Aufruf die Tabelle.
  describe('kaputter Body', () => {
    function makeRequestWithJson(json: () => Promise<unknown>) {
      return { ...makeNextRequest({}), json: vi.fn(json) };
    }

    it.each([
      ['kein JSON', () => Promise.reject(new SyntaxError('Unexpected end of JSON input'))],
      ['JSON null', () => Promise.resolve(null)],
      ['firstName als Zahl', () => Promise.resolve({ ...validBody, firstName: 1 })],
      ['lastName als Objekt', () => Promise.resolve({ ...validBody, lastName: { a: 1 } })],
    ])('%s → 400 ohne console.error und ohne Konto', async (_name, json) => {
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      prismaMock.seller.findUnique.mockResolvedValue(null);
      prismaMock.seller.create.mockResolvedValue(createdSeller);

      const res = await POST(makeRequestWithJson(json));

      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatch(/Pflichtfelder/i);
      expect(consoleErrorSpy).not.toHaveBeenCalled();
      expect(prismaMock.seller.create).not.toHaveBeenCalled();
      consoleErrorSpy.mockRestore();
    });

    it('das IP-Limit greift vor dem Parsen: 429, ohne den Body zu lesen', async () => {
      rateLimitMock.mockImplementation(async (key: string) => !key.startsWith('register:ip:'));
      const req = makeRequestWithJson(() => Promise.reject(new SyntaxError('Unexpected end of JSON input')));

      const res = await POST(req);

      expect(res.status).toBe(429);
      expect(req.json).not.toHaveBeenCalled();
      expect(rateLimitMock).toHaveBeenCalledWith('register:ip:127.0.0.1', { maxRequests: 50, windowMs: 15 * 60 * 1000 });
      expect(rateLimitMock).toHaveBeenCalledTimes(1);
    });

    it('das E-Mail-Limit läuft danach mit der normalisierten Adresse', async () => {
      rateLimitMock.mockImplementation(async (key: string) => !key.startsWith('register:email:'));

      const res = await POST(makeNextRequest({ ...validBody, email: ' Test@Example.com ' }));

      expect(res.status).toBe(429);
      expect(rateLimitMock).toHaveBeenCalledWith('register:email:test@example.com', { maxRequests: 5, windowMs: 15 * 60 * 1000 });
      expect(prismaMock.seller.create).not.toHaveBeenCalled();
    });
  });

  it('returns 500 on DB error', async () => {
    prismaMock.seller.findUnique.mockRejectedValue(new Error('DB error'));
    const res = await POST(makeNextRequest(validBody));
    expect(res.status).toBe(500);
  });

  it('retries with a fresh sellerId on a sellerId collision (P2002, not email)', async () => {
    prismaMock.seller.findUnique.mockResolvedValue(null); // email not found
    prismaMock.seller.create
      .mockRejectedValueOnce({ code: 'P2002', meta: { target: ['sellerId'] } })
      .mockResolvedValueOnce(createdSeller);
    const res = await POST(makeNextRequest(validBody));
    expect(res.status).toBe(200);
    expect(prismaMock.seller.create).toHaveBeenCalledTimes(2);
    // Each retry allocates a fresh id via the atomic counter rather than recomputing from a scan
    expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(2);
  });

  // Nach dem letzten Versuch fiel die sellerId-Kollision in den äußeren catch, der jedes
  // P2002 als „E-Mail bereits registriert" meldete – für eine Adresse, die es nicht gab.
  it('meldet erschöpfte sellerId-Versuche nicht als vergebene E-Mail', async () => {
    prismaMock.seller.findUnique.mockResolvedValue(null);
    prismaMock.seller.create.mockRejectedValue({ code: 'P2002', meta: { target: ['sellerId'] } });
    const res = await POST(makeNextRequest(validBody));
    expect(res.status).toBe(503);
    const { error } = await res.json();
    expect(error).not.toMatch(/E-Mail/);
    expect(error).toMatch(/erneut/);
    expect(prismaMock.seller.create).toHaveBeenCalledTimes(5);
  });

  it('returns 400 when P2002 collision is on the email field', async () => {
    prismaMock.seller.findUnique.mockResolvedValue(null);
    prismaMock.seller.create.mockRejectedValue({ code: 'P2002', meta: { target: ['email'] } });
    const res = await POST(makeNextRequest(validBody));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/bereits registriert/i);
    // No pointless further retries once we know it's an email collision, not a sellerId one.
    expect(prismaMock.seller.create).toHaveBeenCalledTimes(1);
  });

  it('isEmployee is strictly coerced to boolean (truthy non-true values rejected)', async () => {
    prismaMock.seller.findUnique.mockResolvedValue(null);
    prismaMock.seller.create.mockResolvedValue(createdSeller);
    const res = await POST(makeNextRequest({ ...validBody, isEmployee: 'yes', isCashier: true }));
    expect(res.status).toBe(200);
    expect(prismaMock.seller.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ isEmployee: false }) })
    );
    // isCashier must never be settable through registration
    const createCallData = prismaMock.seller.create.mock.calls[0][0].data;
    expect(createCallData.isCashier).toBeUndefined();
  });

  // ─── Atomic sellerId allocation ──────────────────────────────────────────────

  describe('atomic sellerId allocation', () => {
    it('vergibt die ID mit einer einzigen UPDATE-Anweisung (kein Scannen aller vorhandenen IDs)', async () => {
      prismaMock.seller.findUnique.mockResolvedValue(null);
      prismaMock.seller.create.mockResolvedValue(createdSeller);

      await POST(makeNextRequest(validBody));

      expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(1);
      const sql = sqlOf(prismaMock.$queryRaw, 0);
      expect(sql).toContain('UPDATE "SellerIdCounter"');
      // Eine *freie* Nummer nach der Regel vom 24.10.2026 (Stufe, Blockbelegung, Block, Nummer),
      // nicht die nächste nach der höchsten. Ein "+ 1" auf den alten Zählerstand ist genau der
      // Fehler vom 26.08.2026 – siehe Regression unten.
      expect(sql).toContain('generate_series(1000, 9999)');
      expect(sql).toContain('NOT EXISTS');
      expect(sql).toMatch(/ORDER BY[\s\S]*gs % 100 = 0[\s\S]*gs % 10 = 0[\s\S]*COALESCE\(b\.belegt, 0\)[\s\S]*gs \/ 1000[\s\S]*LIMIT 1/);
      expect(sql).not.toContain('"nextId" + 1');
      expect(sql).toContain('RETURNING');
      // Im Normalfall wird nicht nachgesät – das kostet sonst eine Anweisung pro Registrierung
      expect(prismaMock.$executeRaw).not.toHaveBeenCalled();
      // Und schon gar nicht wird wieder die komplette Verkäufertabelle gelesen
      expect(prismaMock.seller.findMany).not.toHaveBeenCalled();
    });

    // ── Regression zum Produktionsvorfall vom 11.08.2026 ───────────────────────
    // Die Zählerzeile fehlte in der Produktivdatenbank: Die Tabelle war zwar angelegt, das
    // seedende INSERT der Migration lief aber nie. Das UPDATE traf damit 0 Zeilen – genau
    // wie bei einem erschöpften Bereich. Der Code deutete das als "alle 9000 IDs vergeben"
    // und blockierte jede Registrierung, obwohl der Bereich praktisch leer war.
    //
    // Entscheidend ist deshalb nicht, dass 0 Zeilen zu irgendeinem Verhalten führen, sondern
    // dass die beiden Ursachen *unterschieden* werden.
    describe('0 betroffene Zeilen sind zweideutig – fehlende Zählerzeile vs. erschöpfter Bereich', () => {
      it('fehlende Zählerzeile: legt sie an und registriert danach normal weiter', async () => {
        prismaMock.seller.findUnique.mockResolvedValue(null);
        prismaMock.seller.create.mockResolvedValue(createdSeller);
        prismaMock.$executeRaw.mockResolvedValue(1);
        prismaMock.$queryRaw
          .mockResolvedValueOnce([])                     // Zeile fehlt → 0 Treffer
          .mockResolvedValueOnce([{ allocated: 1042 }]); // nach dem Nachsäen

        const res = await POST(makeNextRequest(validBody));

        expect(res.status).toBe(200);
        expect(prismaMock.$executeRaw).toHaveBeenCalledTimes(1);
        expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(2);
        expect(prismaMock.seller.create).toHaveBeenCalledWith(
          expect.objectContaining({ data: expect.objectContaining({ sellerId: 1042 }) })
        );
      });

      it('sät die Zeile idempotent, ohne den Startwert aus der höchsten Nummer abzuleiten', async () => {
        prismaMock.seller.findUnique.mockResolvedValue(null);
        prismaMock.seller.create.mockResolvedValue(createdSeller);
        prismaMock.$executeRaw.mockResolvedValue(1);
        prismaMock.$queryRaw
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([{ allocated: 1042 }]);

        await POST(makeNextRequest(validBody));

        const seed = sqlOf(prismaMock.$executeRaw, 0);
        expect(seed).toContain('INSERT INTO "SellerIdCounter"');
        // Ohne ON CONFLICT würde eine parallele Registrierung hier auf einen Primärschlüssel-
        // konflikt laufen, statt einfach weiterzumachen.
        expect(seed).toContain('ON CONFLICT ("id") DO NOTHING');
        // Der Startwert ist bewusst egal – runAllocate() rechnet ihn ohnehin neu aus. Ein aus
        // MAX("sellerId") abgeleiteter Startwert war der eigentliche Fehler: bei verstreuten
        // Nummern brennt er den ganzen Bereich ab, sobald irgendwo die 9999 vergeben ist.
        expect(seed).not.toContain('MAX("sellerId")');
      });

      // ── Regression zum Vorfall vom 26.08.2026 ───────────────────────────────
      // Der Zähler stand auf 10000, weil irgendwann jemand die sellerId 9999 bekommen hatte
      // und der Startwert aus MAX("sellerId") + 1 abgeleitet wurde. Belegt waren 301 von 9000
      // Nummern – die Registrierung meldete trotzdem „alle Verkäufer-IDs sind vergeben".
      // Entscheidend ist, dass eine freie Nummer auch dann vergeben wird, wenn eine hohe
      // Nummer bereits belegt ist.
      it('vergibt eine niedrige freie Nummer, obwohl die 9999 belegt ist', async () => {
        prismaMock.seller.findUnique.mockResolvedValue(null);
        prismaMock.seller.create.mockResolvedValue({ ...createdSeller, sellerId: 1002 });
        // Was die neue Anweisung liefert: die niedrigste Lücke, nicht 9999 + 1.
        prismaMock.$queryRaw.mockResolvedValue([{ allocated: 1002 }]);

        const res = await POST(makeNextRequest(validBody));

        expect(res.status).toBe(200);
        expect(prismaMock.seller.create).toHaveBeenCalledWith(
          expect.objectContaining({ data: expect.objectContaining({ sellerId: 1002 }) })
        );
      });

      it('erschöpfter Bereich: 10000 aus der Anweisung bedeutet 400, nicht sellerId 10000', async () => {
        // Ist keine Nummer mehr frei, liefert COALESCE(MIN(gs), 10000) den Wert 10000. Ohne
        // Obergrenzenprüfung im Aufrufer entstünde daraus eine sellerId außerhalb des Bereichs.
        prismaMock.seller.findUnique.mockResolvedValue(null);
        prismaMock.$queryRaw.mockResolvedValue([{ allocated: 10000 }]);

        const res = await POST(makeNextRequest(validBody));

        expect(res.status).toBe(400);
        expect((await res.json()).error).toMatch(/Alle Verkäufer-IDs sind vergeben/i);
        expect(prismaMock.seller.create).not.toHaveBeenCalled();
      });

      it('fehlende Zählerzeile auch nach dem Nachsäen: meldet 400', async () => {
        prismaMock.seller.findUnique.mockResolvedValue(null);
        mockAllocateSellerId(null); // beide Läufe leer

        const res = await POST(makeNextRequest(validBody));

        expect(res.status).toBe(400);
        expect((await res.json()).error).toMatch(/Alle Verkäufer-IDs sind vergeben/i);
        // Genau ein Nachsäe-Versuch – keine Endlosschleife, kein zweiter Anlauf
        expect(prismaMock.$executeRaw).toHaveBeenCalledTimes(1);
        expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(2);
        expect(prismaMock.seller.create).not.toHaveBeenCalled();
      });

      it('meldet nicht mehr "vergeben", solange das Nachsäen noch eine ID liefern kann', async () => {
        prismaMock.seller.findUnique.mockResolvedValue(null);
        prismaMock.seller.create.mockResolvedValue(createdSeller);
        prismaMock.$executeRaw.mockResolvedValue(1);
        prismaMock.$queryRaw
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([{ allocated: 1000 }]);

        const res = await POST(makeNextRequest(validBody));

        // Der eigentliche Fehler von damals: hier kam ein 400 heraus.
        expect(res.status).toBe(200);
        expect((await res.json()).error).toBeUndefined();
      });
    });

    it('uses whatever id the counter returns, not a hardcoded value', async () => {
      prismaMock.seller.findUnique.mockResolvedValue(null);
      mockAllocateSellerId(4321);
      prismaMock.seller.create.mockResolvedValue({ ...createdSeller, sellerId: 4321 });
      const res = await POST(makeNextRequest(validBody));
      const data = await res.json();
      expect(data.sellerId).toBe(4321);
      expect(prismaMock.seller.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ sellerId: 4321 }) })
      );
    });
  });
});
