import { describe, it, expect } from 'vitest';
import { fmt, fmtPercent } from '@/app/lib/money';

// Zwischen Zahl und Zeichen steht ein schmales geschütztes Leerzeichen (U+202F): schmal laut
// CLAUDE.md, und "12,50" und "€" brechen nie auf zwei Zeilen.
const NARROW_NBSP = '\u202F';

describe('fmt', () => {
  it('schreibt einen Betrag mit Komma und zwei Nachkommastellen', () => {
    expect(fmt(12.5)).toBe(`12,50${NARROW_NBSP}€`);
  });

  it('schreibt ganze und kleine Beträge mit zwei Nachkommastellen', () => {
    expect(fmt(0)).toBe(`0,00${NARROW_NBSP}€`);
    expect(fmt(3)).toBe(`3,00${NARROW_NBSP}€`);
    expect(fmt(0.5)).toBe(`0,50${NARROW_NBSP}€`);
  });

  it('trennt Tausender mit Punkt', () => {
    expect(fmt(1234.5)).toBe(`1.234,50${NARROW_NBSP}€`);
  });

  it('rundet auf ganze Cent', () => {
    expect(fmt(1.005 + 0.001)).toBe(`1,01${NARROW_NBSP}€`);
  });

  it('schreibt einen negativen Betrag mit Minus', () => {
    expect(fmt(-2.5)).toBe(`-2,50${NARROW_NBSP}€`);
  });
});

describe('fmtPercent', () => {
  it('behält die halbe Stelle: 12,5 % bleibt 12,5 %', () => {
    expect(fmtPercent(12.5)).toBe(`12,5${NARROW_NBSP}%`);
    expect(fmtPercent(17.5)).toBe(`17,5${NARROW_NBSP}%`);
  });

  it('schreibt ganze Prozentsätze ohne Nachkommastellen', () => {
    expect(fmtPercent(15)).toBe(`15${NARROW_NBSP}%`);
    expect(fmtPercent(0)).toBe(`0${NARROW_NBSP}%`);
  });
});
