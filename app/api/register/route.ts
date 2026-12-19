import { NextResponse, NextRequest, after } from 'next/server';
import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { generateQR, generateBarcode } from '../../lib/qr';
import { rateLimit } from '../../lib/rateLimit';
import bcrypt from 'bcrypt';
import crypto from 'crypto';
import { getAuth } from '../../lib/apiAuth';
import { normalizeEmail } from '../../lib/auth';
import { deliverMail } from '../../lib/mailQueue';
import { escapeHtml } from '../../lib/escapeHtml';
import { getClientIp } from '../../lib/clientIp';

// Falsche Typen enden als leeres Pflichtfeld (400) statt als Ausnahme.
function stringField(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

// Der Name landet im QR-Code des Verkäufers und in Mails vom eigenen Absender: ohne Grenze
// trägt er beliebig langen fremden Text dorthin.
const MAX_NAME_LENGTH = 60;

// Legt die Zählerzeile an, falls sie fehlt. Der Startwert ist beliebig: runAllocate()
// berechnet ihn bei jedem Aufruf ohnehin neu aus der tatsächlichen Belegung. Idempotent
// durch ON CONFLICT DO NOTHING.
async function seedSellerIdCounter(): Promise<void> {
  await prisma.$executeRaw`
    INSERT INTO "SellerIdCounter" ("id", "nextId")
    VALUES ('default', 1000)
    ON CONFLICT ("id") DO NOTHING
  `;
}

// Setzt nextId auf die nächste zu vergebende Nummer im Bereich 1000-9999 und gibt sie zurück.
//
// Regel (Entscheidung Nutzer, 24.10.2026): Die Nummern sollen über die neun Tausender-Blöcke
// verteilt und möglichst „runde" zuerst vergeben werden. Unter den freien Nummern gilt:
//   1. Stufe: Vielfache von 100 (x000, x100 …) vor Vielfachen von 10 vor allen übrigen. Erst
//      wenn in keinem Block mehr ein freier 100er existiert, kommen 10er dran, dann Einer.
//   2. Innerhalb der Stufe der Block mit den wenigsten belegten Nummern (alle belegten
//      Nummern des Blocks zählen, nicht nur die der Stufe).
//   3. Gleichstand: kleinerer Block. 4. Im Block: kleinste freie Nummer der Stufe.
// Spezifikation in TS: app/lib/sellerIdAllocation.ts (pickSellerId) – muss mit dieser SQL
// übereinstimmen.
//
// Bewusst nicht MAX("sellerId") + 1: die vorhandenen Nummern sind über den ganzen Bereich
// verstreut (historisch selbst vergeben, nicht fortlaufend). Am 26.08.2026 stand der Zähler
// deshalb auf 10000, weil irgendwann jemand die 9999 bekommen hatte – bei 301 von 9000
// belegten Nummern meldete die Registrierung „alle Verkäufer-IDs sind vergeben".
//
// Die Zeile in "SellerIdCounter" bleibt als Serialisierungspunkt erhalten: das UPDATE sperrt
// sie auf Zeilenebene. Der Wert wird nicht fortgeschrieben, sondern jedes Mal neu aus der
// tatsächlichen Belegung berechnet – ein einmal falsch gesetzter Zähler heilt damit von selbst.
//
// Ist der Bereich erschöpft, liefert die Anweisung eine Zeile mit 10000 statt gar keiner.
// Das ist wichtig: „keine Zeile" bedeutet dann eindeutig „Zählerzeile fehlt" (siehe unten)
// und nicht mehr zweierlei.
function runAllocate() {
  return prisma.$queryRaw<{ allocated: number | bigint }[]>`
    UPDATE "SellerIdCounter"
    SET "nextId" = COALESCE((
      SELECT gs
      FROM generate_series(1000, 9999) AS gs
      LEFT JOIN (
        SELECT "sellerId" / 1000 AS blk, COUNT(*) AS belegt
        FROM "Seller"
        GROUP BY 1
      ) b ON b.blk = gs / 1000
      WHERE NOT EXISTS (SELECT 1 FROM "Seller" s WHERE s."sellerId" = gs)
      ORDER BY
        CASE WHEN gs % 100 = 0 THEN 0 WHEN gs % 10 = 0 THEN 1 ELSE 2 END,
        COALESCE(b.belegt, 0),
        gs / 1000,
        gs
      LIMIT 1
    ), 10000)
    WHERE "id" = 'default'
    RETURNING "nextId" AS "allocated"
  `;
}

// Gibt die nächste sellerId nach obiger Regel zurück, oder null wenn der Bereich 1000-9999 voll ist.
async function allocateSellerId(): Promise<number | null> {
  let rows = await runAllocate();

  // Keine betroffene Zeile heißt: die Zählerzeile fehlt. Das passiert auf Installationen, die
  // per `prisma db push` eingerichtet wurden – das legt die Tabelle aus dem Schema an, führt
  // aber das INSERT der Migration nicht aus. Einmal nachsäen und erneut versuchen.
  if (rows.length === 0) {
    await seedSellerIdCounter();
    rows = await runAllocate();
    if (rows.length > 0) {
      console.warn('[REGISTER] SellerIdCounter fehlte und wurde nachträglich angelegt');
    }
  }

  if (rows.length === 0) return null;
  const allocated = Number(rows[0].allocated);
  return allocated <= 9999 ? allocated : null;
}

export async function POST(request: NextRequest) {
  const ip = getClientIp(request);
  const userAgent = request.headers.get('user-agent') || 'unknown';
  let email: string | undefined;

  try {
    // Check if request is from admin (skip validations)
    const auth = await getAuth();
    const isAdmin = auth?.role === 'admin';

    // Rate limiting: per-email (the identity that actually matters for abuse) rather than
    // per-IP – at a bazaar hall or in a family, everyone shares one NAT IP, so a strict
    // per-IP limit locks out legitimate co-located users. A much higher per-IP limit is kept
    // as a coarse guard against a single source hammering the endpoint. Skipped for admin.
    // Das IP-Limit läuft vor dem Parsen, damit auch kaputte Bodys mitzählen; das E-Mail-Limit
    // braucht die Adresse aus dem Body und läuft deshalb danach.
    if (!isAdmin && !(await rateLimit(`register:ip:${ip}`, { maxRequests: 50, windowMs: 15 * 60 * 1000 }))) {
      console.log('[REGISTER] Rate limit exceeded:', { ip, ipAllowed: false });
      return NextResponse.json(
        { error: 'Zu viele Registrierungsversuche. Bitte versuchen Sie es später erneut.' },
        { status: 429 }
      );
    }

    // Kaputtes JSON oder falsche Typen enden als leere Pflichtfelder (400 unten) statt als
    // Ausnahme: console.error schreibt je Aufruf eine ErrorLog-Zeile.
    const body = await request.json().catch(() => null);
    // Trimmen vor jeder Prüfung: sonst wird " " als ausgefülltes Pflichtfeld gewertet und
    // landet als Name im QR-Code/auf den Etiketten.
    email = normalizeEmail(body?.email);
    const firstName = stringField(body?.firstName);
    const lastName = stringField(body?.lastName);
    // Strict boolean coercion – nothing else in the body may influence privileges
    // (isCashier in particular is never settable through registration).
    const isEmployee = body?.isEmployee === true;

    console.log('[REGISTER] Attempt:', {
      email: email ? email.substring(0, 3) + '***' : 'undefined',
      firstName: firstName ? firstName.substring(0, 1) + '***' : 'undefined',
      lastName: lastName ? lastName.substring(0, 1) + '***' : 'undefined',
      isEmployee,
      ip,
      userAgent: userAgent.substring(0, 50),
      timestamp: new Date().toISOString()
    });

    if (!isAdmin && !(await rateLimit(`register:email:${email}`, { maxRequests: 5, windowMs: 15 * 60 * 1000 }))) {
      console.log('[REGISTER] Rate limit exceeded:', { email: email?.substring(0, 3) + '***', ip, emailAllowed: false });
      return NextResponse.json(
        { error: 'Zu viele Registrierungsversuche. Bitte versuchen Sie es später erneut.' },
        { status: 429 }
      );
    }

    // Validate required fields
    if (!email || !firstName || !lastName) {
      console.log('[REGISTER] Failed: Missing fields', { 
        hasEmail: !!email, 
        hasFirstName: !!firstName, 
        hasLastName: !!lastName,
        ip 
      });
      return NextResponse.json(
        { error: 'Fehlende Pflichtfelder: email, firstName, lastName' },
        { status: 400 }
      );
    }

    if (firstName.length > MAX_NAME_LENGTH || lastName.length > MAX_NAME_LENGTH) {
      return NextResponse.json(
        { error: `Vor- und Nachname dürfen höchstens ${MAX_NAME_LENGTH} Zeichen lang sein` },
        { status: 400 }
      );
    }

    // Validate email format
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
      console.log('[REGISTER] Failed: Invalid email format', { email: email?.substring(0, 3) + '***', ip });
      return NextResponse.json(
        { error: 'Ungültige E-Mail Adresse' },
        { status: 400 }
      );
    }

    // Check if email already exists
    const existingSeller = await prisma.seller.findUnique({
      where: { email },
    });

    if (existingSeller) {
      console.log('[REGISTER] Failed: Email already exists', { 
        email: email?.substring(0, 3) + '***', 
        existingSellerId: existingSeller.sellerId,
        ip 
      });
      return NextResponse.json(
        { error: 'Diese E-Mail Adresse ist bereits registriert' },
        { status: 400 }
      );
    }

    // Note: We don't block registration based on active sellers anymore
    // Users can register, but won't be able to activate their seller status if limit is reached

    // Generate password for everyone (crypto-secure temp password)
    const tempPassword = crypto.randomBytes(9).toString('base64url').slice(0, 12);
    const password = await bcrypt.hash(tempPassword, 10);

    let sellerId: number | null = null;
    // ponytail: nebenläufige Registrierungen berechnen dieselbe niedrigste freie Nummer und
    // kollidieren deshalb absichtlich – der P2002-Zweig unten vergibt dann die nächste. Deckt
    // bis zu 5 gleichzeitige Registrierungen ab, was hier reicht (301 Verkäufer insgesamt).
    // Wird das je knapp: Allokation und create in eine $transaction, dann hält die Zeilensperre
    // bis zum Insert und es kollidiert gar nichts mehr.
    const MAX_ATTEMPTS = 5;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      // Atomic allocation – no more loading every existing id and scanning for a gap.
      sellerId = await allocateSellerId();

      // If no ID available (all 9000 IDs are used)
      if (sellerId === null) {
        console.log('[REGISTER] Failed: All IDs used', { ip });
        return NextResponse.json(
          { error: 'Alle Verkäufer-IDs sind vergeben (1000-9999). Keine weiteren Registrierungen möglich.' },
          { status: 400 }
        );
      }

      // Generate QR code and Barcode with format: sellerId_lastName_firstName
      const qrData = `${sellerId}_${lastName}_${firstName}`;
      const qrCode = await generateQR(qrData);
      const barcode = await generateBarcode(qrData);

      try {
        await prisma.seller.create({
          data: {
            sellerId,
            email,
            firstName,
            lastName,
            isEmployee,
            password,
            qrCode,
            barcode,
          },
        });
        break; // success
      } catch (createError: unknown) {
        const err = createError as { code?: string; meta?: { target?: string[] | string } };
        if (err.code === 'P2002') {
          const target = err.meta?.target;
          const targetStr = Array.isArray(target) ? target.join(',') : String(target ?? '');
          if (targetStr.includes('email')) {
            return NextResponse.json(
              { error: 'Diese E-Mail Adresse ist bereits registriert' },
              { status: 400 }
            );
          }
          // sellerId collision (race with a concurrent registration) → retry with a freshly recomputed ID
          if (attempt < MAX_ATTEMPTS) {
            console.log('[REGISTER] sellerId collision, retrying', { sellerId, attempt, ip });
            continue;
          }
          // Not thrown: the outer catch reads every P2002 as "e-mail already registered".
          console.error('POST /api/register sellerId error:', createError, { sellerId, attempts: MAX_ATTEMPTS, ip });
          return NextResponse.json(
            { error: 'Gerade melden sich viele gleichzeitig an. Bitte in einer Minute erneut versuchen.' },
            { status: 503 }
          );
        }
        throw createError;
      }
    }

    try {
      const passwordSection = tempPassword
        ? `<div style="margin-top: 20px; padding: 15px; background-color: #fffbeb; border-left: 4px solid #f59e0b; border-radius: 4px;">
             <h3 style="margin: 0 0 10px 0; color: #92400e;">Ihr Login</h3>
             <p style="margin: 0;">Benutzername: <strong>${escapeHtml(email)}</strong></p>
             <p style="margin: 5px 0 0 0;">Passwort: <strong>${tempPassword}</strong></p>
             <p style="margin: 10px 0 0 0; font-size: 0.9em; color: #78350f;">Bitte ändern Sie Ihr Passwort nach dem ersten Login.</p>
           </div>`
        : '';

      const emailHtml = `
        <div style="font-family:system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial; color:#111827;">
          <h1 style="color:#0f172a;">Willkommen beim Basar</h1>
          <p>Vielen Dank für Ihre Registrierung!</p>
          <p>Ihre Verkäufer-Nummer: <strong>${sellerId}</strong></p>
          ${passwordSection}
          <p style="margin-top:18px;">Bewahren Sie diese Informationen gut auf!</p>
          <p style="margin-top:18px;">Mit freundlichen Grüßen,<br/><strong>Dein Basar-Team</strong></p>
        </div>
      `;

      // Enqueue the confirmation email instead of sending it synchronously – a slow or
      // unavailable SMTP server used to block the request (and QR/barcode generation,
      // bcrypt, and now-atomic id allocation still make this endpoint hot enough that adding
      // a synchronous SMTP round trip on top is what actually risked Vercel timeouts under
      // load). after() below sends it right after the response; the daily cron
      // (app/api/cron/mail-queue/route.ts) retries what is still PENDING. After
      // MAIL_QUEUE_MAX_ATTEMPTS a row lands in status=FAILED with lastError instead of being
      // silently swallowed.
      const queued = await prisma.mailQueue.create({
        data: {
          to: email,
          subject: 'Ihre Registrierung beim Kinderbasar Neukirchen',
          html: emailHtml,
        },
      });

      // after() läuft, nachdem die Antwort raus ist, aber noch in derselben Invocation: der
      // Nutzer wartet nicht auf SMTP, die Mail geht trotzdem sofort raus. Ohne diesen Aufruf
      // wartet die Zeile auf einen Stapellauf – den bis zum 26.08.2026 niemand auslöste, und
      // 36 Mails blieben liegen. Ein Scheduler ist damit nicht mehr die einzige Hoffnung.
      after(() => deliverMail(queued.id));
    } catch (emailError) {
      console.error('POST /api/register mail error:', emailError, { sellerId, ip });
      // Don't return error to client, registration was successful
    }

    console.log('[REGISTER] Success:', { 
      sellerId, 
      email: email?.substring(0, 3) + '***',
      isEmployee,
      ip 
    });

    return NextResponse.json({ 
      success: true, 
      sellerId,
      message: 'Registrierung erfolgreich. Bitte prüfen Sie Ihre E-Mails.'
    });

  } catch (error) {
    console.error('POST /api/register error:', error, { email: email?.substring(0, 3) + '***', ip });

    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return NextResponse.json(
        { error: 'Diese E-Mail Adresse ist bereits registriert' },
        { status: 400 }
      );
    }

    return NextResponse.json(
      { error: 'Registrierung fehlgeschlagen. Bitte versuchen Sie es später erneut.' },
      { status: 500 }
    );
  }
}