import jwt from 'jsonwebtoken';
import { createHash, randomBytes } from 'crypto';
import { env } from './env';

/**
 * Wert für `Seller.resetToken`: nur der SHA-256 des Tokens aus der Mail wird gespeichert. Aus
 * dieser Spalte lässt sich das Token nicht zurückrechnen. Der Link mit dem Token steht aber in
 * `MailQueue.html` der Reset-Mail, also in derselben Datenbank und Sicherung, und setzt bis zum
 * Ablauf des Tokens das Passwort. Ein Salt braucht es nicht: das Token ist 32 Zufallsbytes,
 * kein erratbares Passwort.
 */
export function hashResetToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export const RESET_TOKEN_VALIDITY_MS = 60 * 60 * 1000;

/**
 * Neues Reset-Token für die Mail und die Felder, die dazu an `Seller` gespeichert werden.
 * Gemeinsam für den Selbst-Reset (password-reset/request) und den Admin-Reset.
 */
export function createPasswordReset(now = Date.now()) {
  const token = randomBytes(32).toString('hex');
  return {
    resetUrl: `${process.env.NEXT_PUBLIC_BASE_URL || 'https://localhost:3000'}/password-reset/${token}`,
    sellerData: { resetToken: hashResetToken(token), resetTokenExpiry: new Date(now + RESET_TOKEN_VALIDITY_MS) },
  };
}

// Gültigkeit von Login-Token UND Cookie: 3 Tage, für alle Rollen. Ein Basar läuft Fr–So;
// bei 24 h lief die Anmeldung mitten im Betrieb ab (Basar 10/2026: Kasse brach ab, Warenkorb
// weg). Bewusst ein fester Ablauf statt gleitend erneuerter Token: eine Erneuerung pro Request
// kostet Rechenzeit und Schreibzugriffe, ein fester Ablauf kostet nichts.
export const SESSION_MAX_AGE_SECONDS = 3 * 24 * 60 * 60;

/**
 * Optionen des Sitzungs-Cookies `token`, für Setzen und Löschen (Logout mit maxAge 0). Ein
 * abweichender `path` beim Löschen träfe ein anderes Cookie als das gesetzte.
 */
export function sessionCookieOptions(maxAgeInSeconds = SESSION_MAX_AGE_SECONDS) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    maxAge: maxAgeInSeconds,
    path: '/',
  };
}

/** Optionen des Cookies `sellerId`: im Browser lesbar, Verkäufer- und Mitarbeiterseiten lesen die Nummer daraus. */
export function sellerIdCookieOptions(maxAgeInSeconds = SESSION_MAX_AGE_SECONDS) {
  return { ...sessionCookieOptions(maxAgeInSeconds), httpOnly: false };
}

export const createToken = (payload: object) => {
  return jwt.sign(payload, env.JWT_SECRET, { expiresIn: SESSION_MAX_AGE_SECONDS });
};

export const verifyToken = (token: string) => {
  return jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'] });
};

// E-Mail aus Formularen enthält regelmäßig Leerzeichen am Rand (Copy&Paste, Autofill,
// Mobiltastatur hängt nach der Autokorrektur eins an). Ungetrimmt landet " a@b.de " in der
// Datenbank und der spätere Login mit "a@b.de" findet die Zeile nicht mehr – die Anmeldung
// scheitert dauerhaft mit "Ungültige Anmeldedaten". Deshalb an *jeder* Stelle, die eine
// E-Mail entgegennimmt (Registrierung, Login, Admin-Bearbeitung, Passwort-Reset), über
// diese Funktion normalisieren. Nicht-Strings werden zu '' und damit von den
// Pflichtfeld-Prüfungen abgefangen. Leerzeichen *innerhalb* der Adresse fängt die
// Formatprüfung ab (`[^\s@]+@[^\s@]+\.[^\s@]+`).
export const normalizeEmail = (email: unknown): string =>
  typeof email === 'string' ? email.trim().toLowerCase() : '';