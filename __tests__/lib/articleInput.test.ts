import { describe, it, expect } from 'vitest';
import { normalizeTags, parseArticleInput, parseArticleFields } from '@/app/lib/articleInput';
import { findPriceProblem, PRICE_GRID_MESSAGE, PRICE_TOO_HIGH_MESSAGE } from '@/app/lib/articlePrice';

// Preisraster: Vielfache von 0,50 €, mindestens 0,50 €. Eine Regel für Formular und Server.
describe('findPriceProblem', () => {
  it.each([0.5, 1, 2.5, 20, 9999.5, '0.50', '2.5', '12'])('%p liegt im Raster', (price) => {
    expect(findPriceProblem(price)).toBeNull();
  });

  it.each([0.01, 3.33, 0.49, 2.25, 2.505, 0, -0.5, '3.33'])('%p liegt nicht im Raster', (price) => {
    expect(findPriceProblem(price)).toBe(PRICE_GRID_MESSAGE);
  });

  it.each(['5abc', '', ' ', '0x10', '1e2', NaN, Infinity, null, undefined, true, {}])('%p ist keine Zahl', (price) => {
    expect(findPriceProblem(price)).toBe('Der Preis ist keine gültige Zahl.');
  });

  it('über der Spaltengrenze', () => {
    expect(findPriceProblem(10000)).toBe(PRICE_TOO_HIGH_MESSAGE);
  });
});

describe('normalizeTags', () => {
  it('trimmt, entfernt Doppelte ohne Groß/klein und schreibt Standard-Tags kanonisch', () => {
    expect(normalizeTags([' sommer ', 'SOMMER', 'Mädchen  4 J.', 'mädchen 4 j.', '', 7, null])).toEqual(['Sommer', 'Mädchen 4 J.']);
  });
  it('kein Array → leer; höchstens 10 Tags à 30 Zeichen', () => {
    expect(normalizeTags('Sommer')).toEqual([]);
    expect(normalizeTags(Array.from({ length: 15 }, (_, i) => `t${i}`))).toHaveLength(10);
    expect(normalizeTags(['x'.repeat(50)])[0]).toHaveLength(30);
  });
});

describe('parseArticleInput', () => {
  it('lehnt fehlenden, nicht positiven und zu hohen Preis ab', () => {
    expect(parseArticleInput({ title: 'A' })).toHaveProperty('error');
    expect(parseArticleInput({ title: 'A', price: -1 })).toHaveProperty('error');
    expect(parseArticleInput({ title: 'A', price: 100000 })).toHaveProperty('error');
  });
  it('lehnt Preise außerhalb des Rasters und "5abc" ab', () => {
    expect(parseArticleInput({ title: 'A', price: 0.01 })).toEqual({ error: PRICE_GRID_MESSAGE });
    expect(parseArticleInput({ title: 'A', price: 3.33 })).toEqual({ error: PRICE_GRID_MESSAGE });
    expect(parseArticleInput({ title: 'A', price: '5abc' })).toEqual({ error: 'Der Preis ist keine gültige Zahl.' });
  });
  it('trimmt den Titel und lehnt einen Titel aus Leerzeichen ab', () => {
    expect(parseArticleInput({ title: '   ', price: 2 })).toEqual({ error: 'Beschreibung und Preis sind Pflichtfelder' });
    expect(parseArticleInput({ title: '  Jacke  ', price: 2 })).toEqual({
      data: { title: 'Jacke', sizeLabel: null, gender: null, price: 2, tags: [] },
    });
  });
  it('unbekanntes Geschlecht wird null, Tags werden normalisiert', () => {
    expect(parseArticleInput({ title: 'A', price: '2.5', gender: 'x', tags: ['winter'] })).toEqual({
      data: { title: 'A', sizeLabel: null, gender: null, price: 2.5, tags: ['Winter'] },
    });
  });
});

// Bearbeiten ohne Preis: der Preis ist nach dem Anlegen gesperrt, ein alter Preis außerhalb
// des Rasters darf das Bearbeiten von Titel und Größe nicht blockieren.
describe('parseArticleFields', () => {
  it('prüft Titel, Größe, Geschlecht und Tags, keinen Preis', () => {
    expect(parseArticleFields({ title: ' Jacke ', sizeLabel: '110', gender: 'Junge', price: 3.33 })).toEqual({
      data: { title: 'Jacke', sizeLabel: '110', gender: 'Junge', tags: [] },
    });
    expect(parseArticleFields({ title: ' ' })).toEqual({ error: 'Beschreibung ist ein Pflichtfeld' });
  });
});
