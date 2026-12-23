import { NextResponse } from 'next/server';
import { prisma } from '../../lib/prisma';
import { createToken, normalizeEmail, sellerIdCookieOptions, sessionCookieOptions } from '../../lib/auth';
import { rateLimit, refundRateLimit } from '../../lib/rateLimit';
import { env } from '../../lib/env';
import { getClientIp } from '../../lib/clientIp';
import bcrypt from 'bcrypt';

// bcrypt-Hash eines verworfenen Zufallswerts, gleiche Kosten (10) wie die gespeicherten
// Passwörter. Unbekannte Konten und Konten ohne Passwort werden dagegen verglichen: sonst kommt
// ihre Antwort um die Dauer eines bcrypt-Laufs schneller und verrät, welche Adressen registriert
// sind.
const UNKNOWN_ACCOUNT_HASH = '$2b$10$WiVEgb2Zzmw3pKFW5QpYAujxck/1cYTICUJuZDKB6grntsiicgjgG';

// Der Admin ist ein einziges statisches Passwort: das IP-Limit allein ließe es von vielen IPs
// aus raten. Dieser Schlüssel zählt die Versuche mit dem Admin-Namen über alle IPs, und zwar vor
// der Passwortprüfung: sonst kämen parallele Versuche am Limit vorbei. Eine erfolgreiche Anmeldung
// gibt ihre eigene Zählung zurück, gezählt bleiben also nur Fehlversuche.
// Preis: während eines Angriffs ist auch der echte Admin bis zu 15 Minuten gesperrt.
const ADMIN_LOGIN_LIMIT = { maxRequests: 10, windowMs: 15 * 60 * 1000 };

export async function POST(request: Request) {
  const ip = getClientIp(request);
  const userAgent = request.headers.get('user-agent') || 'unknown';
  
  try {
    // Rate limiting: 30 login attempts per 15 minutes per IP. Vor dem Parsen, damit auch
    // kaputte Bodys mitzählen.
    const rateLimitKey = `login:${ip}`;

    if (!(await rateLimit(rateLimitKey, { maxRequests: 30, windowMs: 15 * 60 * 1000 }))) {
      console.log('[LOGIN] Rate limit exceeded:', { ip });
      return NextResponse.json(
        { error: 'Zu viele Login-Versuche. Bitte versuchen Sie es später erneut.' },
        { status: 429 }
      );
    }

    // Kaputte Eingaben sind kein Serverfehler: 400 ohne console.error, das sonst je Aufruf
    // eine ErrorLog-Zeile schreibt.
    const body = await request.json().catch(() => null);
    if (typeof body?.email !== 'string' || typeof body?.password !== 'string') {
      return NextResponse.json(
        { error: 'Ungültige Anmeldedaten' },
        { status: 400 }
      );
    }
    const password: string = body.password;

    console.log('[LOGIN] Attempt:', {
      email: body.email.substring(0, 3) + '***',
      ip,
      userAgent: userAgent.substring(0, 50),
      timestamp: new Date().toISOString()
    });

    // Trimmen und Kleinschreibung – Alt-Datensätze können noch mit Leerzeichen gespeichert
    // sein, aber die Eingabe muss zumindest hier sauber ankommen.
    const email = normalizeEmail(body.email);

    const isAdminName = email === env.ADMIN_USER.toLowerCase();
    if (isAdminName && !(await rateLimit('login:admin', ADMIN_LOGIN_LIMIT))) {
      console.log('[LOGIN] Admin rate limit exceeded:', { ip });
      return NextResponse.json(
        { error: 'Zu viele Login-Versuche. Bitte versuchen Sie es später erneut.' },
        { status: 429 }
      );
    }

    if (isAdminName && password === env.ADMIN_PASS) {
      await refundRateLimit('login:admin', ADMIN_LOGIN_LIMIT);
      console.log('[LOGIN] Success: Admin login', { ip });
      const token = createToken({ role: 'admin' });
      const response = NextResponse.json({ success: true, role: 'admin' });
      response.cookies.set('token', token, sessionCookieOptions());
      return response;
    }

    if (isAdminName) {
      // Über console.error landet der Fehlversuch in ErrorLog und löst die Alarmmail aus.
      const failedAdminLogin = new Error('Admin-Anmeldung mit falschem Passwort');
      console.error('POST /api/login admin error:', failedAdminLogin, { ip });
    }

    // Find seller
    const seller = await prisma.seller.findUnique({
      where: { email },
    });

    if (!seller) {
      await bcrypt.compare(password, UNKNOWN_ACCOUNT_HASH);
      console.log('[LOGIN] Failed: User not found', { email: email?.substring(0, 3) + '***', ip });
      return NextResponse.json(
        { error: 'Ungültige Anmeldedaten' },
        { status: 401 }
      );
    }
    
    if (!seller.password) {
      await bcrypt.compare(password, UNKNOWN_ACCOUNT_HASH);
      console.log('[LOGIN] Failed: No password set', { sellerId: seller.sellerId, email: email?.substring(0, 3) + '***', ip });
      return NextResponse.json(
        { error: 'Ungültige Anmeldedaten' },
        { status: 401 }
      );
    }

    // Verify password
    const validPassword = await bcrypt.compare(password, seller.password);

    if (!validPassword) {
      console.log('[LOGIN] Failed: Invalid password', { sellerId: seller.sellerId, email: email?.substring(0, 3) + '***', ip });
      return NextResponse.json(
        { error: 'Ungültige Anmeldedaten' },
        { status: 401 }
      );
    }

    // Create token
    const role = seller.isEmployee ? 'employee' : 'seller';
    const token = createToken({
      sellerId: seller.sellerId,
      role: role,
      isEmployee: seller.isEmployee,
      isCashier: seller.isCashier,
    });

    console.log('[LOGIN] Success:', { 
      sellerId: seller.sellerId, 
      role, 
      email: email?.substring(0, 3) + '***',
      ip 
    });

    const response = NextResponse.json({ success: true, role: role, sellerId: seller.sellerId });
    response.cookies.set('token', token, sessionCookieOptions());
    response.cookies.set('sellerId', seller.sellerId.toString(), sellerIdCookieOptions());
    return response;

  } catch (error) {
    console.error('POST /api/login error:', error, { ip });
    return NextResponse.json(
      { error: 'Anmeldung fehlgeschlagen' },
      { status: 500 }
    );
  }
}