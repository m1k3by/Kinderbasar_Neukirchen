const euroFormat = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' });
const percentFormat = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 2 });

/** Schmal laut CLAUDE.md, und geschützt: Zahl und Zeichen brechen nie auf zwei Zeilen. */
const NARROW_NBSP = '\u202F';

/** Betrag in Euro: 1234.5 → "1.234,50 €", mit schmalem geschütztem Leerzeichen vor dem €. */
export function fmt(amountInEuro: number): string {
  // Intl setzt ein normal breites geschütztes Leerzeichen (U+00A0) vor das €.
  return euroFormat.format(amountInEuro).replace('\u00A0', NARROW_NBSP);
}

/** Prozentsatz, nicht auf ganze Zahlen gerundet: 12.5 → "12,5 %". */
export function fmtPercent(percent: number): string {
  return `${percentFormat.format(percent)}${NARROW_NBSP}%`;
}
