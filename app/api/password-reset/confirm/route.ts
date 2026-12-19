import { NextResponse } from 'next/server';
import { prisma } from '@/app/lib/prisma';
import bcrypt from 'bcrypt';
import { rateLimit } from '@/app/lib/rateLimit';
import { getClientIp } from '@/app/lib/clientIp';
import { hashResetToken } from '@/app/lib/auth';
import { findPasswordProblem } from '@/app/lib/password';

export async function POST(req: Request) {
  const ip = getClientIp(req);

  try {
    // Gleiche IP-Grenze wie password-reset/request, vor dem Parsen: die Route ist offen und
    // jeder Aufruf fragt die Datenbank nach dem Token.
    if (!(await rateLimit(`password-reset-confirm:ip:${ip}`, { maxRequests: 50, windowMs: 15 * 60 * 1000 }))) {
      return NextResponse.json(
        { error: 'Zu viele Anfragen. Bitte versuchen Sie es später erneut.' },
        { status: 429 }
      );
    }

    // Kaputtes JSON oder falsche Typen sind kein Serverfehler: 400 ohne console.error, das
    // je Aufruf eine ErrorLog-Zeile schreibt.
    const body = await req.json().catch(() => null);
    const token = body?.token;
    const newPassword = body?.newPassword;

    if (typeof token !== 'string' || typeof newPassword !== 'string' || !token || !newPassword) {
      return NextResponse.json(
        { error: 'Token und neues Passwort sind erforderlich' },
        { status: 400 }
      );
    }

    const passwordProblem = findPasswordProblem(newPassword);
    if (passwordProblem) {
      return NextResponse.json({ error: passwordProblem }, { status: 400 });
    }

    // Suche Seller mit diesem Token
    const seller = await prisma.seller.findUnique({
      where: { resetToken: hashResetToken(token) },
    });

    if (!seller) {
      return NextResponse.json(
        { error: 'Ungültiger oder abgelaufener Reset-Link' },
        { status: 400 }
      );
    }

    // Prüfe ob Token abgelaufen ist
    if (!seller.resetTokenExpiry || seller.resetTokenExpiry < new Date()) {
      return NextResponse.json(
        { error: 'Dieser Reset-Link ist abgelaufen. Bitte fordern Sie einen neuen an.' },
        { status: 400 }
      );
    }

    // Hash neues Passwort
    const hashedPassword = await bcrypt.hash(newPassword, 10);

    // Update Passwort und lösche Token
    await prisma.seller.update({
      where: { sellerId: seller.sellerId },
      data: {
        password: hashedPassword,
        resetToken: null,
        resetTokenExpiry: null,
      },
    });

    return NextResponse.json({
      message: 'Passwort erfolgreich zurückgesetzt',
    });

  } catch (error) {
    console.error('POST /api/password-reset/confirm error:', error);
    return NextResponse.json(
      { error: 'Ein Fehler ist aufgetreten. Bitte versuchen Sie es später erneut.' },
      { status: 500 }
    );
  }
}
