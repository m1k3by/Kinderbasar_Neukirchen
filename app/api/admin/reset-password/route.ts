import { NextResponse, NextRequest } from 'next/server';
import { prisma } from '../../../lib/prisma';
import { requireAdmin } from '../../../lib/apiAuth';
import { escapeHtml } from '../../../lib/escapeHtml';
import { createPasswordReset } from '../../../lib/auth';
import { deliverMail } from '../../../lib/mailQueue';

// Der Admin setzt kein Passwort, er schickt denselben Reset-Link wie password-reset/request.
// Das bisherige Passwort gilt weiter, bis der Nutzer ein neues setzt: scheitert die Zustellung,
// bleibt das Konto benutzbar, und kein Klartext-Passwort liegt in MailQueue.html.
export async function POST(request: NextRequest) {
  const authResult = await requireAdmin();
  if (authResult.response) return authResult.response;

  try {
    const { sellerId } = await request.json();

    if (!sellerId) {
      return NextResponse.json(
        { error: 'Seller ID ist erforderlich' },
        { status: 400 }
      );
    }

    const seller = await prisma.seller.findUnique({
      where: { sellerId: parseInt(sellerId, 10) },
    });

    if (!seller) {
      return NextResponse.json(
        { error: 'Verkäufer/Mitarbeiter nicht gefunden' },
        { status: 404 }
      );
    }

    const { resetUrl, sellerData } = createPasswordReset();

    const emailHtml = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; color: #111827;">
        <h1 style="color: #0f172a;">Passwort zurücksetzen</h1>
        <p>Hallo ${escapeHtml(seller.firstName)} ${escapeHtml(seller.lastName)},</p>
        <p>ein Administrator des Kinderbasars Neukirchen hat für Ihr Konto (${escapeHtml(seller.email)}) das Zurücksetzen des Passworts ausgelöst.</p>
        <p>Klicken Sie auf den folgenden Link, um ein neues Passwort zu setzen:</p>
        <p>
          <a href="${resetUrl}" style="display: inline-block; padding: 12px 24px; background-color: #4F46E5; color: white; text-decoration: none; border-radius: 6px; font-weight: bold;">
            Neues Passwort setzen
          </a>
        </p>
        <p>Oder kopieren Sie diesen Link in Ihren Browser:</p>
        <p style="word-break: break-all; color: #666;">${resetUrl}</p>
        <p><strong>Dieser Link ist 1 Stunde gültig.</strong> Bis Sie ein neues Passwort setzen, gilt Ihr bisheriges Passwort weiter.</p>
        <p style="margin-top: 18px;">
          Mit freundlichen Grüßen,<br/>
          <strong>Ihr Basar-Team</strong>
        </p>
        <hr style="margin: 24px 0; border: none; border-top: 1px solid #ddd;">
        <p style="color: #666; font-size: 12px;">Kinderbasar Neukirchen</p>
      </div>
    `;

    // Token und Mail in einer Transaktion: kein gültiges Token ohne eingereihte Mail.
    const [, queued] = await prisma.$transaction([
      prisma.seller.update({ where: { sellerId: seller.sellerId }, data: sellerData }),
      prisma.mailQueue.create({
        data: {
          to: seller.email,
          subject: 'Passwort zurücksetzen - Kinderbasar Neukirchen',
          html: emailHtml,
        },
      }),
    ]);

    // Vor der Antwort zustellen, nicht in after(): der Link gilt 1 Stunde, die Queue wiederholt
    // erst mit dem nächsten Cron-Lauf. Eine nachgesendete Mail trüge einen abgelaufenen Link.
    if (!(await deliverMail(queued.id))) {
      return NextResponse.json(
        { error: `Die Mail mit dem Link an ${seller.email} wurde nicht zugestellt. Das bisherige Passwort gilt weiter. Bitte später erneut auslösen.` },
        { status: 502 }
      );
    }

    console.log('[RESET-PASSWORD] Success:', { sellerId: seller.sellerId });

    return NextResponse.json({
      success: true,
      message: `Link zum Zurücksetzen an ${seller.email} gesendet. Das bisherige Passwort gilt, bis ein neues gesetzt ist.`,
    });

  } catch (error) {
    console.error('POST /api/admin/reset-password error:', error);
    return NextResponse.json(
      { error: 'Ein Fehler ist beim Zurücksetzen des Passworts aufgetreten.' },
      { status: 500 }
    );
  }
}
