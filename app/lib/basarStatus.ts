/**
 * Statusablauf eines Basars: DRAFT → OPEN → ACTIVE → CLOSED, jeder Schritt einzeln, und jeder
 * genau einen Schritt zurücknehmbar.
 *
 * Eine Quelle für Server (PATCH /api/basars/[id]/status) und Oberfläche (/admin/basars/[id]).
 * Vorher standen die Übergänge zweimal im Code, und die Oberfläche kannte nur „vorwärts":
 * Der Server erlaubte das Zurücknehmen längst, ein Knopf dafür fehlte. Ein versehentliches
 * „→ Schließen" am Verkaufstag hätte alle Kassen stillgelegt, ohne Weg zurück in der App.
 *
 * Bewusst eigener String-Typ statt `BasarStatus` aus @prisma/client: diese Datei läuft auch
 * im Browser, und dort soll nichts aus dem Prisma-Paket landen.
 */
export type BasarStatusValue = 'DRAFT' | 'OPEN' | 'ACTIVE' | 'CLOSED';

export const NEXT_STATUS: Record<BasarStatusValue, BasarStatusValue | null> = {
  DRAFT: 'OPEN',
  OPEN: 'ACTIVE',
  ACTIVE: 'CLOSED',
  CLOSED: null,
};

export const PREVIOUS_STATUS: Record<BasarStatusValue, BasarStatusValue | null> = {
  DRAFT: null,
  OPEN: 'DRAFT',
  ACTIVE: 'OPEN',
  CLOSED: 'ACTIVE',
};

export const STATUS_LABELS: Record<BasarStatusValue, string> = {
  DRAFT: 'Entwurf',
  OPEN: 'Offen',
  ACTIVE: 'Aktiv',
  CLOSED: 'Geschlossen',
};

/**
 * Was ein Statuswechsel bewirkt – für die Rückfrage vor dem Klick. Jede Aussage ist im Code
 * belegt, nicht abgeleitet:
 *  - Artikel anlegen/übernehmen nur bei OPEN (articles/route.ts, articles/import/route.ts),
 *    löschen gesperrt bei ACTIVE/CLOSED (articles/[artId]/route.ts)
 *  - Kassieren nur bei ACTIVE (sales/route.ts)
 *  - Abrechnungen erzeugen nur bei CLOSED (settlements/route.ts); Neu-Erzeugen ersetzt alle;
 *    CLOSED → ACTIVE löscht sie (status/route.ts)
 *  - Provision, Gebühr, Limits gesperrt bei ACTIVE (lockedFieldsForActiveBasar)
 *  - Anmelden für Verkäufer gesperrt bei DRAFT und CLOSED (participation/route.ts)
 *  - Abmelden für alle gesperrt bei ACTIVE und CLOSED (isDeregistrationLocked)
 *  - Offline gespeicherte Verkäufe liegen nur im IndexedDB des Kassengeräts; der Server sieht
 *    sie nicht. Nach dem Wechsel lehnt er sie ab, die Kasse legt sie unter „Manuelle Prüfung
 *    erforderlich“ (kasse/page.tsx, rejectedSyncAction)
 * Wer einen dieser Punkte im Code ändert, muss den Text hier mitziehen.
 */
const OFFLINE_SALES_HINT =
  'Vorher an jeder Kasse nachsehen, dass oben kein „Sync ausstehend“ steht: offline gespeicherte Verkäufe ' +
  'lehnt der Server danach ab, sie landen dann unter „Manuelle Prüfung erforderlich“.';

const WARNINGS: Record<string, string> = {
  'DRAFT->OPEN':
    'Verkäufer können sich in den eingestellten Zeiträumen anmelden und Artikel anlegen.',
  'OPEN->ACTIVE':
    'Ab jetzt kann an den Kassen kassiert werden.\n' +
    'Artikel anlegen, übernehmen und löschen ist dann für alle gesperrt, ebenso Änderungen an Provision, Gebühr und Limits.\n' +
    'Abmelden vom Basar ist dann nicht mehr möglich.',
  'ACTIVE->CLOSED':
    'Danach kann an KEINER Kasse mehr kassiert werden.\n' +
    'Erst dann lassen sich die Abrechnungen erzeugen.\n' +
    OFFLINE_SALES_HINT,
  'CLOSED->ACTIVE':
    'Die Kassen funktionieren wieder.\n' +
    'Bereits erzeugte Abrechnungen werden dabei gelöscht – nach dem erneuten Schließen neu erzeugen.',
  'ACTIVE->OPEN':
    'Kassieren ist dann an ALLEN Kassen gesperrt.\n' +
    'Verkäufer können wieder Artikel anlegen und löschen; verkaufte Artikel bleiben verkauft. ' +
    'Nur nutzen, um einen Fehlklick zu korrigieren.\n' +
    OFFLINE_SALES_HINT,
  'OPEN->DRAFT':
    'Verkäufer können sich dann nicht mehr anmelden und keine Artikel mehr anlegen.',
};

/**
 * Ab ACTIVE hängen an der Teilnahme Verkäufe und die Abrechnung: eine Abmeldung fiele aus dem
 * Sammeldruck „nur aktive", und der Verkäufer könnte sie selbst nicht zurücknehmen.
 * Server (participation/route.ts) und Verkäuferseite entscheiden hiermit dasselbe.
 */
export function isDeregistrationLocked(status: BasarStatusValue): boolean {
  return status === 'ACTIVE' || status === 'CLOSED';
}

export function transitionWarning(from: BasarStatusValue, to: BasarStatusValue): string {
  return WARNINGS[`${from}->${to}`] ?? '';
}

/**
 * Vollständiger Text der Rückfrage, damit Vorwärts- und Rückwärtsknopf überall gleich fragen.
 * `title` für die Basar-Liste: dort muss in der Rückfrage stehen, *welcher* Basar gemeint ist.
 */
export function transitionConfirmText(from: BasarStatusValue, to: BasarStatusValue, title?: string): string {
  const warning = transitionWarning(from, to);
  const subject = title ? `„${title}": ` : '';
  return `${subject}Status von „${STATUS_LABELS[from]}" zu „${STATUS_LABELS[to]}" ändern?` + (warning ? `\n\n${warning}` : '');
}
