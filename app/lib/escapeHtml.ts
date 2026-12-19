/**
 * Maskiert fremde Eingabe für Mail-HTML. React maskiert selbst, Template-Strings nicht: ein
 * Name oder eine Fehlermeldung von außen setzte sonst beliebiges HTML, etwa einen Link, in eine
 * Mail vom eigenen Absender.
 */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
}
