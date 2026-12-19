import { NextResponse, after } from 'next/server';
import { prisma } from '../../../../lib/prisma';
import { requireAuth } from '../../../../lib/apiAuth';
import { requireBasarAccess } from '../../../../lib/basarAccess';
import { isActivationOpen } from '../../../../lib/basarWindows';
import { TERMS_VERSION, PRIVACY_VERSION } from '../../../../lib/legalDocs';
import { deliverMail } from '../../../../lib/mailQueue';
import { escapeHtml } from '../../../../lib/escapeHtml';
import { getClientIp } from '../../../../lib/clientIp';
import { isDeregistrationLocked, STATUS_LABELS } from '../../../../lib/basarStatus';

// PUT /api/basars/:id/participation – seller/employee an- oder abmelden für genau
// diesen Basar. Ersetzt PUT /api/sellers/seller-status, das ein globales
// Seller.sellerStatusActive umschaltete und damit nicht zwischen Basaren
// unterscheiden konnte.
export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ip = getClientIp(request);

  try {
    const authResult = await requireAuth();
    if (authResult.response) return authResult.response;
    const { auth } = authResult;

    const { id: basarId } = await params;
    // Testbasar: nur Admin und Eingeladene, sonst 404 (app/lib/basarAccess.ts).
    const denied = await requireBasarAccess(authResult.auth, basarId);
    if (denied) return denied;
    const body = await request.json();
    const { sellerId: sellerIdInput, isActive, acceptedTerms } = body;

    if (typeof isActive !== 'boolean') {
      return NextResponse.json({ error: 'isActive (boolean) ist ein Pflichtfeld' }, { status: 400 });
    }

    const sellerId = sellerIdInput !== undefined
      ? (typeof sellerIdInput === 'string' ? parseInt(sellerIdInput, 10) : sellerIdInput)
      : auth.sellerId;

    if (!sellerId || isNaN(sellerId)) {
      console.log('[PARTICIPATION] Failed: Invalid sellerId', { sellerIdInput, ip });
      return NextResponse.json({ error: 'Ungültige Verkäufer-ID' }, { status: 400 });
    }

    // Self-or-admin: non-admins may only change their own participation.
    if (auth.role !== 'admin' && auth.sellerId !== sellerId) {
      console.log('[PARTICIPATION] Failed: sellerId mismatch', { sellerId, callerSellerId: auth.sellerId, ip });
      return NextResponse.json({ error: 'Nicht autorisiert' }, { status: 403 });
    }

    console.log('[PARTICIPATION] Attempt:', { basarId, sellerId, requestedActive: isActive, ip, timestamp: new Date().toISOString() });

    const [basar, seller] = await Promise.all([
      prisma.basar.findUnique({ where: { id: basarId } }),
      prisma.seller.findUnique({ where: { sellerId } }),
    ]);

    if (!basar) return NextResponse.json({ error: 'Basar nicht gefunden' }, { status: 404 });
    if (!seller) return NextResponse.json({ error: 'Verkäufer nicht gefunden' }, { status: 404 });

    const existing = await prisma.basarSeller.findUnique({
      where: { basarId_sellerId: { basarId, sellerId } },
    });

    if (!isActive && existing?.isActive && isDeregistrationLocked(basar.status)) {
      console.log('[PARTICIPATION] Failed: deregistration locked', { basarId, sellerId, status: basar.status, ip });
      return NextResponse.json(
        { error: `Abmelden ist im Basar-Status „${STATUS_LABELS[basar.status]}" nicht mehr möglich.` },
        { status: 409 }
      );
    }

    // Meldet sich jemand selbst an, muss er AGB und Datenschutzerklärung bestätigt haben.
    // Ein Admin, der stellvertretend aktiviert, kann diese Zustimmung nicht abgeben –
    // dort bleibt termsAcceptedAt leer, statt eine fremde Zustimmung zu fingieren.
    const isSelfActivation = isActive && !(existing?.isActive) && auth.sellerId === sellerId;

    if (isActive && !(existing?.isActive)) {
      // Nur beim (Re-)Aktivieren prüfen – Abmelden sperrt allein der Status (oben).
      if (auth.role !== 'admin') {
        if (basar.isArchived || basar.status === 'CLOSED' || basar.status === 'DRAFT') {
          return NextResponse.json(
            { error: 'Für diesen Basar ist derzeit keine Teilnahme möglich.' },
            { status: 403 }
          );
        }

        if (!isActivationOpen(basar, seller.isEmployee)) {
          console.log('[PARTICIPATION] Failed: activation window closed', { basarId, sellerId, isEmployee: seller.isEmployee, ip });
          return NextResponse.json(
            {
              error: seller.isEmployee
                ? 'Die Aktivierung ist derzeit nicht möglich. Der Aktivierungszeitraum für Mitarbeiter ist geschlossen.'
                : 'Die Aktivierung ist derzeit nicht möglich. Der Aktivierungszeitraum für Verkäufer ist geschlossen.',
            },
            { status: 403 }
          );
        }

        // maxSellers begrenzt die Plätze auf der Fläche, nicht eine Personengruppe:
        // Mitarbeiter verkaufen ebenfalls und belegen deshalb einen Platz. Gezählt wird
        // jede aktive Teilnahme, und die Grenze gilt für jeden, der sich aktiviert.
        // Vorher war beides auf Nicht-Mitarbeiter eingeschränkt – die Startseite
        // (app/page.tsx) zählte dagegen schon immer alle aktiven Zeilen. Dadurch meldete
        // sie „ausgebucht", während die Prüfung hier noch fast 90 weitere durchgelassen
        // hätte. Beide rechnen jetzt dasselbe.
        // Gezählt wird unten, zusammen mit dem Schreiben unter Sperre (atomar).
      }
    }

    // Die Platzgrenze gilt nur für Nicht-Admins beim (Re-)Aktivieren (siehe oben).
    const capacityGated = isActive && !(existing?.isActive) && auth.role !== 'admin';

    // Erst prüfen, ob eine Teilnahme überhaupt möglich ist – eine fehlende Zustimmung
    // zu melden, wenn der Basar ohnehin geschlossen ist, wäre irreführend. Bei capacityGated
    // folgt diese Prüfung in der Transaktion, NACH der Platzprüfung ("ausgebucht" zuerst).
    if (!capacityGated && isSelfActivation && acceptedTerms !== true) {
      console.log('[PARTICIPATION] Failed: terms not accepted', { basarId, sellerId, ip });
      return NextResponse.json(
        { error: 'Bitte bestätige die AGB und die Datenschutzerklärung, um teilzunehmen.' },
        { status: 400 }
      );
    }

    // Zustimmungsnachweis: Zeitpunkt *und* Fassung der beiden Dokumente. Die Fassungen kommen
    // aus der Serverkonstante, nicht aus dem Request – ein Client könnte sonst behaupten, einer
    // beliebigen (etwa längst ersetzten) Fassung zugestimmt zu haben.
    const consent = {
      termsAcceptedAt: new Date(),
      termsVersion: TERMS_VERSION,
      privacyVersion: PRIVACY_VERSION,
    };

    const upsertParticipation = (db: Pick<typeof prisma, 'basarSeller'>) => db.basarSeller.upsert({
      where: { basarId_sellerId: { basarId, sellerId } },
      update: {
        isActive,
        ...(isActive ? { activatedAt: new Date() } : {}),
        ...(isSelfActivation ? consent : {}),
      },
      create: {
        basarId,
        sellerId,
        isActive,
        activatedAt: isActive ? new Date() : null,
        ...(isSelfActivation ? consent : { termsAcceptedAt: null, termsVersion: null, privacyVersion: null }),
      },
    });

    // Platzgrenze atomar: Zählen und Aktivieren unter einer Sperre auf der Basar-Zeile.
    // Vorher zählten drei gleichzeitige Anmeldungen beim letzten freien Platz alle "1 von 2"
    // und kamen alle durch. Der Wartende zählt nach dem Commit des Vorgängers neu.
    let basarSeller;
    if (capacityGated) {
      const outcome = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM "Basar" WHERE id = ${basarId} FOR UPDATE`;
        const activeSellers = await tx.basarSeller.count({ where: { basarId, isActive: true } });
        if (activeSellers >= basar.maxSellers) return { full: activeSellers } as const;
        if (isSelfActivation && acceptedTerms !== true) return { terms: true } as const;
        return { row: await upsertParticipation(tx) } as const;
      });
      if ('full' in outcome) {
        console.log('[PARTICIPATION] Failed: capacity reached', { basarId, sellerId, isEmployee: seller.isEmployee, activeSellers: outcome.full, maxSellers: basar.maxSellers, ip });
        return NextResponse.json(
          { error: `Die maximale Anzahl von ${basar.maxSellers} Teilnehmern für diesen Basar ist bereits erreicht.` },
          { status: 400 }
        );
      }
      if ('terms' in outcome) {
        console.log('[PARTICIPATION] Failed: terms not accepted', { basarId, sellerId, ip });
        return NextResponse.json(
          { error: 'Bitte bestätige die AGB und die Datenschutzerklärung, um teilzunehmen.' },
          { status: 400 }
        );
      }
      basarSeller = outcome.row;
    } else {
      basarSeller = await upsertParticipation(prisma);
    }

    // War dies eine (Re-)Aktivierung, die vorher nicht aktiv war? Dann jetzt genau in diesem
    // Moment die Anlieferungs-/Abholzeiten per Mail bestätigen – das ist der Zeitpunkt, an dem
    // diese Info für den Verkäufer relevant wird (Registrierung selbst ist basar-unabhängig
    // und verschickt keine Logistik-Infos mehr).
    if (isActive && !(existing?.isActive)) {
      try {
        const formatDateTime = (value: Date | null | undefined) => {
          if (!value) return null;
          try {
            const date = value instanceof Date ? value : new Date(value);
            return date.toLocaleString('de-DE', {
              weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric',
              hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin',
            });
          } catch { return null; }
        };

        const deliveryStart = formatDateTime(basar.deliveryStart);
        const deliveryEnd = formatDateTime(basar.deliveryEnd);
        const deliveryStart2 = formatDateTime(basar.deliveryStart2);
        const deliveryEnd2 = formatDateTime(basar.deliveryEnd2);
        const pickupStart = formatDateTime(basar.pickupStart);
        const pickupEnd = formatDateTime(basar.pickupEnd);
        const pickupStart2 = formatDateTime(basar.pickupStart2);
        const pickupEnd2 = formatDateTime(basar.pickupEnd2);

        const deliverySection = deliveryStart && deliveryEnd
          ? `<div style="margin-top:20px;padding:14px;border-radius:8px;background:#f3f4f6;border:1px solid #e5e7eb;">
               <strong>Anlieferung</strong><br/>
               <span style="font-size:0.95em;">Zeitfenster 1:</span><br/>
               <span>${deliveryStart}</span><br/><span>${deliveryEnd}</span>
               ${deliveryStart2 && deliveryEnd2 ? `
                 <br/><br/><span style="font-size:0.95em;">Zeitfenster 2:</span><br/>
                 <span>${deliveryStart2}</span><br/><span>${deliveryEnd2}</span>
               ` : ''}
             </div>`
          : '';

        const pickupSection = pickupStart && pickupEnd
          ? `<div style="margin-top:12px;padding:14px;border-radius:8px;background:#f3f4f6;border:1px solid #e5e7eb;">
               <strong>Abholung</strong><br/>
               <span style="font-size:0.95em;">Zeitfenster 1:</span><br/>
               <span>${pickupStart}</span><br/><span>${pickupEnd}</span>
               ${pickupStart2 && pickupEnd2 ? `
                 <br/><br/><span style="font-size:0.95em;">Zeitfenster 2:</span><br/>
                 <span>${pickupStart2}</span><br/><span>${pickupEnd2}</span>
               ` : ''}
             </div>`
          : '';

        const datesBox = (deliverySection || pickupSection)
          ? `<div style="margin-top:20px;display:flex;flex-direction:column;gap:10px;">${deliverySection}${pickupSection}</div>`
          : '';

        const emailHtml = `
          <div style="font-family:system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial; color:#111827;">
            <h1 style="color:#0f172a;">Teilnahme bestätigt: ${escapeHtml(basar.title)}</h1>
            <p>Hallo ${escapeHtml(seller.firstName)}, deine Teilnahme am Basar <strong>${escapeHtml(basar.title)}</strong> ist jetzt aktiv.</p>
            ${datesBox}
            <p style="margin-top:18px;">Mit freundlichen Grüßen,<br/><strong>Dein Basar-Team</strong></p>
          </div>
        `;

        const queued = await prisma.mailQueue.create({
          data: {
            to: seller.email,
            subject: `Teilnahme bestätigt: ${basar.title}`,
            html: emailHtml,
          },
        });

        // Siehe app/api/register/route.ts: after() stellt zu, ohne die Antwort aufzuhalten.
        after(() => deliverMail(queued.id));
      } catch (emailError) {
        console.error('PUT /api/basars/[id]/participation mail error:', emailError, { basarId, sellerId, ip });
        // Teilnahme-Aktivierung selbst darf durch einen Mail-Fehler nicht scheitern.
      }
    }

    console.log('[PARTICIPATION] Success:', { basarId, sellerId, newActive: basarSeller.isActive, ip });

    return NextResponse.json({ success: true, isActive: basarSeller.isActive });
  } catch (error) {
    console.error('PUT /api/basars/[id]/participation error:', error, { ip });
    return NextResponse.json({ error: 'Fehler beim Aktualisieren der Teilnahme' }, { status: 500 });
  }
}
