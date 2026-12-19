import { describe, it, expect } from 'vitest';
import { findPasswordProblem, MIN_PASSWORD_LENGTH, MAX_PASSWORD_BYTES } from '@/app/lib/password';

describe('findPasswordProblem', () => {
  it('Grenzen: mindestens 10 Zeichen, höchstens 72 Byte (bcrypt liest nur 72)', () => {
    expect(MIN_PASSWORD_LENGTH).toBe(10);
    expect(MAX_PASSWORD_BYTES).toBe(72);
  });

  it('lehnt 9 Zeichen ab und nennt die Mindestlänge', () => {
    expect(findPasswordProblem('a'.repeat(9))).toBe('Das Passwort muss mindestens 10 Zeichen lang sein');
  });

  it('nimmt genau 10 und genau 72 Byte an', () => {
    expect(findPasswordProblem('a'.repeat(10))).toBeNull();
    expect(findPasswordProblem('a'.repeat(72))).toBeNull();
  });

  it('lehnt 73 Byte ab: bcrypt schnitte den Rest still ab', () => {
    expect(findPasswordProblem('a'.repeat(73))).toBe('Das Passwort darf höchstens 72 Byte lang sein (Umlaute zählen doppelt)');
  });

  it('zählt Byte, nicht Zeichen: 37 Umlaute sind 74 Byte', () => {
    expect(findPasswordProblem('ä'.repeat(37))).toBe('Das Passwort darf höchstens 72 Byte lang sein (Umlaute zählen doppelt)');
  });
});
