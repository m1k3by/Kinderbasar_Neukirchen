/**
 * Höchster speicherbarer Artikelpreis in €.
 *
 * Das ist die technische Spaltengrenze von `Article.price` und `SellerArticle.price`
 * (`Decimal(6,2)` → 9999.99), KEINE fachliche Regel. Darüber wirft Postgres „numeric field
 * overflow" und der Nutzer sieht einen 500er. Eine niedrigere fachliche Obergrenze wäre eine
 * Orga-Entscheidung.
 */
export const MAX_ARTICLE_PRICE = 9999.99;

export const PRICE_TOO_HIGH_MESSAGE = 'Preis zu hoch – höchstens 9.999,99 €.';

/** Preisraster: Vielfache von 0,50 €, mindestens 0,50 €. */
export const PRICE_STEP_IN_CENTS = 50;

export const PRICE_GRID_MESSAGE = 'Der Preis muss ein Vielfaches von 0,50 € sein (z.B. 0,50 – 1,00 – 1,50 …)';

const PRICE_NOT_A_NUMBER_MESSAGE = 'Der Preis ist keine gültige Zahl.';

/**
 * Prüft einen neuen Artikelpreis aus Formular (Zeichenkette) oder Request-Body (Zahl).
 * null = gültig, sonst die Meldung für den Nutzer. Formular und Server nutzen dieselbe
 * Funktion: eine Regel, die nur im Browser gilt, umgeht jeder direkte Aufruf.
 */
export function findPriceProblem(input: unknown): string | null {
  let price: number;
  if (typeof input === 'number') {
    price = input;
  } else if (typeof input === 'string' && /^\d+(\.\d+)?$/.test(input.trim())) {
    price = Number(input.trim());
  } else {
    return PRICE_NOT_A_NUMBER_MESSAGE;
  }
  if (!Number.isFinite(price)) return PRICE_NOT_A_NUMBER_MESSAGE;
  if (price > MAX_ARTICLE_PRICE) return PRICE_TOO_HIGH_MESSAGE;

  const priceInCents = Math.round(price * 100);
  const hasFractionOfCent = Math.abs(price * 100 - priceInCents) > 1e-6;
  if (hasFractionOfCent || priceInCents < PRICE_STEP_IN_CENTS || priceInCents % PRICE_STEP_IN_CENTS !== 0) {
    return PRICE_GRID_MESSAGE;
  }
  return null;
}
