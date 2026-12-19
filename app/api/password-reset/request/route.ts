import { NextResponse, after } from 'next/server';
import { prisma } from '@/app/lib/prisma';
import { deliverMail } from '@/app/lib/mailQueue';
import { rateLimit } from '@/app/lib/rateLimit';
import { normalizeEmail, createPasswordReset } from '@/app/lib/auth';
import { escapeHtml } from '@/app/lib/escapeHtml';
import { getClientIp } from '@/app/lib/clientIp';

function tooManyRequests() {
  return NextResponse.json(
    { error: 'Zu viele Anfragen. Bitte versuchen Sie es später erneut.' },
    { status: 429 }
  );
}

export async function POST(req: Request) {
  const ip = getClientIp(req);

  try {
    // Rate limiting: per-email (the identity that actually matters here) rather than per-IP
    // – a bazaar hall or a family shares one NAT IP, so a strict per-IP limit would lock out
    // legitimate co-located users. A much higher per-IP limit is kept as a coarse abuse guard.
    // Rate limiting by email does not weaken the anti-enumeration response below: both a
    // known and an unknown email get throttled identically, and the ambiguous success
    // message is unchanged either way.
    // Das IP-Limit läuft vor dem Parsen, damit auch kaputte Bodys mitzählen; das E-Mail-Limit
    // braucht die Adresse aus dem Body und läuft deshalb danach.
    if (!(await rateLimit(`password-reset:ip:${ip}`, { maxRequests: 50, windowMs: 15 * 60 * 1000 }))) {
      return tooManyRequests();
    }

    // Kaputtes JSON endet als fehlende E-Mail (400) statt als Ausnahme: console.error schreibt
    // je Aufruf eine ErrorLog-Zeile.
    const body = await req.json().catch(() => null);
    const email = normalizeEmail(body?.email);

    if (!email) {
      return NextResponse.json(
        { error: 'E-Mail ist erforderlich' },
        { status: 400 }
      );
    }

    if (!(await rateLimit(`password-reset:email:${email}`, { maxRequests: 5, windowMs: 15 * 60 * 1000 }))) {
      return tooManyRequests();
    }

    // Suche Seller mit dieser E-Mail
    const seller = await prisma.seller.findUnique({
      where: { email },
    });

    // Aus Sicherheitsgründen immer erfolgreiche Antwort zurückgeben
    // (verhindert E-Mail-Enumeration)
    if (!seller) {
      return NextResponse.json({
        message: 'Falls ein Konto mit dieser E-Mail existiert, wurde ein Reset-Link gesendet.',
      });
    }

    // Gespeichert wird der Hash, die Mail trägt das Token.
    const { resetUrl, sellerData } = createPasswordReset();
    await prisma.seller.update({
      where: { sellerId: seller.sellerId },
      data: sellerData,
    });

    // Über die MailQueue statt direkt per SMTP: eine bekannte Adresse wartete sonst auf den
    // Mailserver und antwortete bei einer Störung mit 500, eine unbekannte nie. Antwortzeit
    // und Status verrieten so, ob ein Konto existiert.
    const queued = await prisma.mailQueue.create({
      data: {
        to: seller.email,
        subject: 'Passwort zurücksetzen - Kinderbasar Neukirchen',
        html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
          <h2>Passwort zurücksetzen</h2>
          <p>Hallo ${escapeHtml(seller.firstName)} ${escapeHtml(seller.lastName)},</p>
          <p>Sie haben eine Anfrage zum Zurücksetzen Ihres Passworts gestellt.</p>
          <p>Klicken Sie auf den folgenden Link, um Ihr Passwort zurückzusetzen:</p>
          <p>
            <a href="${resetUrl}" style="display: inline-block; padding: 12px 24px; background-color: #4F46E5; color: white; text-decoration: none; border-radius: 6px;">
              Passwort zurücksetzen
            </a>
          </p>
          <p>Oder kopieren Sie diesen Link in Ihren Browser:</p>
          <p style="word-break: break-all; color: #666;">${resetUrl}</p>
          <p><strong>Dieser Link ist 1 Stunde gültig.</strong></p>
          <p>Falls Sie diese Anfrage nicht gestellt haben, können Sie diese E-Mail ignorieren.</p>
          <hr style="margin: 24px 0; border: none; border-top: 1px solid #ddd;">
          <p style="color: #666; font-size: 12px;">Kinderbasar Neukirchen</p>
        </div>
      `,
      },
    });

    // Siehe app/api/register/route.ts: after() stellt zu, ohne die Antwort aufzuhalten.
    after(() => deliverMail(queued.id));

    return NextResponse.json({
      message: 'Falls ein Konto mit dieser E-Mail existiert, wurde ein Reset-Link gesendet.',
    });

  } catch (error) {
    console.error('POST /api/password-reset/request error:', error);
    return NextResponse.json(
      { error: 'Ein Fehler ist aufgetreten. Bitte versuchen Sie es später erneut.' },
      { status: 500 }
    );
  }
}
