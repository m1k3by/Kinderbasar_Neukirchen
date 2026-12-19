/**
 * Pfad, unter dem ein Browserfehler gemeldet wird. Das Reset-Token im Pfad ist ein
 * Zugangsschlüssel: unter /admin/logs gelesen, setzt es innerhalb seiner Gültigkeit das
 * Passwort des Kontos.
 */
export function reportedRoute(pathname: string): string {
  return pathname.replace(/^\/password-reset\/[^/]+/, '/password-reset/[token]');
}
