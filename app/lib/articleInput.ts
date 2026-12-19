import { findPriceProblem } from './articlePrice';

/** Immer angebotene Tags – es gibt einen Sommer- und einen Winterbasar. */
export const DEFAULT_TAGS = ['Sommer', 'Winter'] as const;
const MAX_TAGS = 10;
const MAX_TAG_LENGTH = 30;

/**
 * Bereinigt eine Tag-Liste aus einem Request-Body: trimmt, kürzt, entfernt Doppelte
 * (ohne Groß-/Kleinschreibung) und schreibt Standard-Tags kanonisch („sommer" → „Sommer"),
 * damit der Filter nicht zwei Sommer kennt. Alles, was kein String ist, fällt weg.
 */
export function normalizeTags(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of input) {
    if (typeof raw !== 'string') continue;
    let tag = raw.trim().replace(/\s+/g, ' ').substring(0, MAX_TAG_LENGTH);
    if (!tag) continue;
    const key = tag.toLowerCase();
    tag = DEFAULT_TAGS.find(d => d.toLowerCase() === key) ?? tag;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

export interface ArticleInput {
  title: string;
  sizeLabel: string | null;
  gender: string | null;
  price: number;
  tags: string[];
}

function trimmedTitle(title: unknown): string {
  return title ? String(title).trim().substring(0, 120) : '';
}

/**
 * Prüft die Artikelfelder ohne Preis – für das Bearbeiten (PATCH /api/seller-articles): der
 * Preis ist nach dem Anlegen gesperrt, ein alter Preis außerhalb des Rasters bleibt gültig.
 */
export function parseArticleFields(body: Record<string, unknown>): { data: Omit<ArticleInput, 'price'> } | { error: string } {
  const { sizeLabel, gender } = body ?? {};
  const title = trimmedTitle(body?.title);
  if (!title) return { error: 'Beschreibung ist ein Pflichtfeld' };
  return {
    data: {
      title,
      sizeLabel: sizeLabel ? String(sizeLabel).substring(0, 40) : null,
      gender: gender === 'Junge' || gender === 'Mädchen' || gender === 'Unisex' ? gender : null,
      tags: normalizeTags(body.tags),
    },
  };
}

/**
 * Prüft die Artikelfelder eines Request-Bodys – gemeinsam für das Anlegen im Basar
 * (POST /api/basars/[id]/articles) und im eigenen Artikelbestand (/api/seller-articles).
 */
export function parseArticleInput(body: Record<string, unknown>): { data: ArticleInput } | { error: string } {
  const price = body?.price;
  if (!trimmedTitle(body?.title) || price === undefined || price === null || price === '') {
    return { error: 'Beschreibung und Preis sind Pflichtfelder' };
  }
  const priceProblem = findPriceProblem(price);
  if (priceProblem) return { error: priceProblem };
  const fields = parseArticleFields(body);
  if ('error' in fields) return fields;
  return { data: { ...fields.data, price: Number(price) } };
}
