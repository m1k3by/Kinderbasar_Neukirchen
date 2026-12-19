// Regeln für ein selbst gewähltes Passwort. Server (change-password, password-reset/confirm)
// und die Formulare im Browser prüfen mit derselben Funktion, damit der Hinweis im Formular
// nicht von der Antwort des Servers abweicht.

export const MIN_PASSWORD_LENGTH = 10;

/** bcrypt liest nur die ersten 72 Byte; alles danach ginge still verloren. */
export const MAX_PASSWORD_BYTES = 72;

/** Meldung für ein Passwort, das die Regeln verletzt, sonst null. */
export function findPasswordProblem(password: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `Das Passwort muss mindestens ${MIN_PASSWORD_LENGTH} Zeichen lang sein`;
  }
  if (new TextEncoder().encode(password).length > MAX_PASSWORD_BYTES) {
    return `Das Passwort darf höchstens ${MAX_PASSWORD_BYTES} Byte lang sein (Umlaute zählen doppelt)`;
  }
  return null;
}
