import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import jwt from 'jsonwebtoken';
import { env } from './env';
import { prisma } from './prisma';

export interface TokenPayload {
  role: 'admin' | 'seller' | 'employee';
  sellerId?: number;
  isEmployee?: boolean;
  isCashier?: boolean;
  /** Ausstellungszeitpunkt in Sekunden, von jsonwebtoken bei jedem Token gesetzt. */
  iat?: number;
}

/**
 * 401, wenn das Token vor dem Anlegen der jetzigen Zeile ausgestellt wurde, sonst null.
 *
 * Nach dem Löschen eines Kontos wird seine Nummer neu vergeben, und ein Token trägt nur die
 * Nummer: das Token des gelöschten Vorbesitzers gälte sonst für das neue Konto. `iat` zählt
 * ganze Sekunden, `createdAt` Millisekunden; verglichen wird auf ganze Sekunden, sonst fiele
 * eine Anmeldung in derselben Sekunde wie die Anlage durch. Ein Token ohne `iat` stellt
 * createToken() nie aus und wird abgelehnt.
 */
export function rejectTokenOfEarlierHolder(auth: TokenPayload, accountCreatedAt: Date): NextResponse | null {
  const accountCreatedAtSeconds = Math.floor(accountCreatedAt.getTime() / 1000);
  if (auth.iat !== undefined && auth.iat >= accountCreatedAtSeconds) {
    return null;
  }
  console.log('[AUTH] Token älter als das Konto abgelehnt:', { sellerId: auth.sellerId, iat: auth.iat, accountCreatedAtSeconds });
  return NextResponse.json({ error: 'Nicht autorisiert' }, { status: 401 });
}

/** Reads the `token` cookie and verifies it. Returns null on missing/invalid token. */
export async function getAuth(): Promise<TokenPayload | null> {
  try {
    const cookieStore = await cookies();
    const token = cookieStore.get('token')?.value;
    if (!token) return null;
    const decoded = jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'] }) as TokenPayload;
    return decoded;
  } catch {
    return null;
  }
}

/**
 * Wohin „zurück" für die gerade angemeldete Person führt – `/` nur für Nichtangemeldete.
 *
 * Gedacht für die Kopfzeilen der öffentlichen Seiten (Impressum, Datenschutz, AGB). Die
 * verlinkten bis zum 06.09.2026 fest auf `/`, und `/` ist die öffentliche Startseite, die
 * ausschließlich „Login" anbietet. Wer aus der laufenden Sitzung heraus auf das Impressum
 * klickte – der Footer steht über app/layout.tsx auf *jeder* Seite – landete deshalb auf
 * einer Seite, die wie eine Abmeldung aussieht. Abgemeldet wurde dabei nie jemand: das
 * Cookie blieb gültig, nur die Kopfzeile wusste nichts davon.
 */
export async function homeHref(): Promise<string> {
  const auth = await getAuth();
  if (!auth) return '/';
  return auth.role === 'admin' ? '/admin' : '/seller';
}

type AuthResult = { auth: TokenPayload; response?: undefined } | { auth?: undefined; response: NextResponse };

/** Any authenticated user (admin, seller, or employee). */
export async function requireAuth(): Promise<AuthResult> {
  const auth = await getAuth();
  if (!auth) {
    return { response: NextResponse.json({ error: 'Nicht autorisiert' }, { status: 401 }) };
  }
  return { auth };
}

/** Admin only. */
export async function requireAdmin(): Promise<AuthResult> {
  const result = await requireAuth();
  if (result.response) return result;
  if (result.auth.role !== 'admin') {
    return { response: NextResponse.json({ error: 'Nur Admins' }, { status: 403 }) };
  }
  return result;
}

/**
 * Admin or cashier.
 *
 * Das Kassiererrecht wird aus der Datenbank gelesen, nicht aus dem Token: das Token gilt drei
 * Tage (app/lib/auth.ts) und behält `isCashier`, auch nachdem der Admin das Recht entzogen
 * hat – die Person konnte bis 11.11.2026 das ganze Basarwochenende weiter kassieren und
 * stornieren. Kostet einen Lesezugriff je Kassenanfrage; dieselbe Abwägung wie bei
 * `isEmployee` in POST /api/basars/[id]/articles.
 */
export async function requireCashier(): Promise<AuthResult> {
  const result = await requireAuth();
  if (result.response) return result;
  if (result.auth.role === 'admin') return result;

  const seller = result.auth.sellerId
    ? await prisma.seller.findUnique({ where: { sellerId: result.auth.sellerId }, select: { isCashier: true, createdAt: true } })
    : null;
  if (seller?.isCashier !== true) {
    return { response: NextResponse.json({ error: 'Nur Kassierer oder Admins dürfen kassieren' }, { status: 403 }) };
  }
  const rejected = rejectTokenOfEarlierHolder(result.auth, seller.createdAt);
  if (rejected) return { response: rejected };
  return result;
}
