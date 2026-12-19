import { describe, it, expect } from 'vitest';
import { formatAsGermanDate, formatAsGermanDateTimeLocal, isDST, parseAsGermanTime, parseHhMm, shiftsOverlap } from '@/app/lib/time';

describe('isDST', () => {
  it('returns false in January (MEZ)', () => {
    expect(isDST(new Date('2025-01-15T12:00:00Z'))).toBe(false);
  });

  it('returns true in July (MESZ)', () => {
    expect(isDST(new Date('2025-07-15T12:00:00Z'))).toBe(true);
  });

  // Umstellung jeweils am letzten Sonntag um 01:00 UTC (März 02:00 MEZ, Oktober 03:00 MESZ).
  // 2027 ist der 31.10. ein Sonntag, 2030 der 31.03.
  const lastSundays = [
    { march: '2025-03-30', october: '2025-10-26' },
    { march: '2026-03-29', october: '2026-10-25' },
    { march: '2027-03-28', october: '2027-10-31' },
    { march: '2028-03-26', october: '2028-10-29' },
    { march: '2030-03-31', october: '2030-10-27' },
  ];

  it.each(lastSundays)('Sommerzeit beginnt am $march um 01:00 UTC', ({ march }) => {
    expect(isDST(new Date(`${march}T00:59:59Z`))).toBe(false);
    expect(isDST(new Date(`${march}T01:00:00Z`))).toBe(true);
  });

  it.each(lastSundays)('Sommerzeit endet am $october um 01:00 UTC', ({ october }) => {
    expect(isDST(new Date(`${october}T00:59:59Z`))).toBe(true);
    expect(isDST(new Date(`${october}T01:00:00Z`))).toBe(false);
  });

  it('nennt die Tage aus dem Befund richtig (31. ist ein Sonntag)', () => {
    expect(isDST(new Date('2027-10-28T12:00:00Z'))).toBe(true);
    expect(isDST(new Date('2027-10-31T12:00:00Z'))).toBe(false);
    expect(isDST(new Date('2026-03-29T12:00:00Z'))).toBe(true);
    expect(isDST(new Date('2030-03-27T12:00:00Z'))).toBe(false);
  });

  it('stimmt 2025 bis 2035 an jedem Tag um 12:00 UTC mit Europe/Berlin aus Intl überein', () => {
    const berlinHour = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', hour: '2-digit', hourCycle: 'h23' });
    const mismatches: string[] = [];
    for (let day = Date.UTC(2025, 0, 1, 12); day < Date.UTC(2036, 0, 1); day += 86_400_000) {
      const date = new Date(day);
      const isBerlinSummer = berlinHour.format(date) === '14';
      if (isDST(date) !== isBerlinSummer) mismatches.push(date.toISOString().slice(0, 10));
    }
    expect(mismatches).toEqual([]);
  });

  it('handles leap year 2028 correctly (safe mid-month dates)', () => {
    expect(isDST(new Date('2028-02-15T12:00:00Z'))).toBe(false); // February = winter
    expect(isDST(new Date('2028-08-15T12:00:00Z'))).toBe(true);  // August = summer
  });

  it('handles year 2030 with clear summer/winter dates', () => {
    expect(isDST(new Date('2030-01-01T12:00:00Z'))).toBe(false);
    expect(isDST(new Date('2030-07-01T12:00:00Z'))).toBe(true);
  });
});

describe('parseAsGermanTime', () => {
  it('empty string returns epoch', () => {
    expect(parseAsGermanTime('')).toEqual(new Date(0));
  });

  it('date-only string gets T00:00:00 appended and MEZ offset', () => {
    // Winter (MEZ = +01:00): 2025-11-01T00:00 Berlin = 2025-10-31T23:00 UTC
    const d = parseAsGermanTime('2025-11-01');
    expect(d.toISOString()).toBe('2025-10-31T23:00:00.000Z');
  });

  it('ISO string with Z is returned as-is', () => {
    const iso = '2025-07-15T10:00:00.000Z';
    expect(parseAsGermanTime(iso).toISOString()).toBe(iso);
  });

  it('string already containing '+' is returned as-is', () => {
    const str = '2025-07-15T10:00:00+02:00';
    const d = parseAsGermanTime(str);
    // 10:00+02:00 = 08:00 UTC
    expect(d.toISOString()).toBe('2025-07-15T08:00:00.000Z');
  });

  it('summer datetime gets MESZ offset +02:00', () => {
    // 2025-07-15T10:00 Berlin = 2025-07-15T08:00 UTC (MESZ = +02:00)
    const d = parseAsGermanTime('2025-07-15T10:00');
    expect(d.toISOString()).toBe('2025-07-15T08:00:00.000Z');
  });

  it('winter datetime gets MEZ offset +01:00', () => {
    // 2025-11-01T10:00 Berlin = 2025-11-01T09:00 UTC (MEZ = +01:00)
    const d = parseAsGermanTime('2025-11-01T10:00');
    expect(d.toISOString()).toBe('2025-11-01T09:00:00.000Z');
  });

  it('datetime at midnight in summer gets correct offset', () => {
    const d = parseAsGermanTime('2025-06-21T00:00');
    expect(d.toISOString()).toBe('2025-06-20T22:00:00.000Z');
  });

  // Umstellungstage 2026: 29.03. (02:00 MEZ → 03:00 MESZ), 25.10. (03:00 MESZ → 02:00 MEZ).
  it('liest die Stunde vor der Umstellung im März noch als MEZ', () => {
    expect(parseAsGermanTime('2026-03-29T01:30').toISOString()).toBe('2026-03-29T00:30:00.000Z');
  });

  it('schiebt die Stunde, die es im März nicht gibt, um eine Stunde vor: 02:30 wird 03:30 MESZ', () => {
    expect(parseAsGermanTime('2026-03-29T02:30').toISOString()).toBe('2026-03-29T01:30:00.000Z');
  });

  it('liest die Stunde vor der doppelten Stunde im Oktober noch als MESZ', () => {
    expect(parseAsGermanTime('2026-10-25T01:30').toISOString()).toBe('2026-10-24T23:30:00.000Z');
  });

  it('liest die Stunde, die es im Oktober zweimal gibt, als die zweite (MEZ): 02:30 wird 01:30 UTC', () => {
    expect(parseAsGermanTime('2026-10-25T02:30').toISOString()).toBe('2026-10-25T01:30:00.000Z');
  });

  it('liest die Stunde nach der Umstellung in der neuen Zeit', () => {
    expect(parseAsGermanTime('2026-03-29T03:00').toISOString()).toBe('2026-03-29T01:00:00.000Z');
    expect(parseAsGermanTime('2026-10-25T03:00').toISOString()).toBe('2026-10-25T02:00:00.000Z');
  });

  it('behält Sekunden', () => {
    expect(parseAsGermanTime('2025-07-15T10:00:30').toISOString()).toBe('2025-07-15T08:00:30.000Z');
  });

  it('malformed string without date parts falls through to Date constructor', () => {
    const d = parseAsGermanTime('invalid-date');
    expect(d.toString()).toContain('Invalid Date');
  });
});

describe('formatAsGermanDateTimeLocal / formatAsGermanDate', () => {
  it('schreibt einen Moment als Berliner Uhrzeit, Sommer und Winter', () => {
    expect(formatAsGermanDateTimeLocal(new Date('2025-07-15T08:00:00Z'))).toBe('2025-07-15T10:00');
    expect(formatAsGermanDateTimeLocal('2025-11-01T09:00:00Z')).toBe('2025-11-01T10:00');
  });

  it('schreibt das Berliner Datum, auch wenn UTC noch am Vortag ist', () => {
    expect(formatAsGermanDate(new Date('2025-06-20T22:30:00Z'))).toBe('2025-06-21');
  });

  it('ist die Umkehrung von parseAsGermanTime, auch an den Umstellungstagen', () => {
    for (const local of ['2026-03-29T01:30', '2026-03-29T03:00', '2026-10-25T01:30', '2026-10-25T03:00']) {
      expect(formatAsGermanDateTimeLocal(parseAsGermanTime(local))).toBe(local);
    }
  });

  it('liefert einen leeren String für fehlende oder ungültige Werte', () => {
    expect(formatAsGermanDateTimeLocal(null)).toBe('');
    expect(formatAsGermanDate(undefined)).toBe('');
    expect(formatAsGermanDate('kein Datum')).toBe('');
  });
});

describe('parseHhMm', () => {
  it('rechnet Uhrzeiten in Minuten seit Mitternacht um', () => {
    expect(parseHhMm('00:00')).toBe(0);
    expect(parseHhMm('16:30')).toBe(990);
    expect(parseHhMm('23:59')).toBe(1439);
  });

  it('akzeptiert einstellige Stunden', () => {
    expect(parseHhMm('9:00')).toBe(540);
  });

  it('liefert null für unbrauchbare Werte', () => {
    for (const bad of ['', null, undefined, 'abc', '25:00', '10:75', '1000', '10-30']) {
      expect(parseHhMm(bad)).toBeNull();
    }
  });
});

describe('shiftsOverlap', () => {
  const shift = (timeFrom: string, timeTo: string) => ({ timeFrom, timeTo });

  // Der gemeldete Fall: eine Schicht endet um 18:00, die nächste beginnt um 18:00.
  it('erlaubt direkt aneinandergrenzende Schichten', () => {
    expect(shiftsOverlap(shift('16:00', '18:00'), shift('18:00', '20:00'))).toBe(false);
    expect(shiftsOverlap(shift('18:00', '20:00'), shift('16:00', '18:00'))).toBe(false);
  });

  // Kulanzgrenze: bis einschließlich 3 Minuten wird durchgelassen, ab 4 blockiert.
  it('erlaubt bis zu 3 Minuten Überschneidung und blockiert ab 4', () => {
    expect(shiftsOverlap(shift('16:00', '18:00'), shift('17:57', '20:00'))).toBe(false);
    expect(shiftsOverlap(shift('16:00', '18:00'), shift('17:56', '20:00'))).toBe(true);
  });

  it('blockiert echte Doppelbuchungen', () => {
    // Screenshot-Fall: 16-18 Uhr und 16-20 Uhr sind zwei Stunden parallel.
    expect(shiftsOverlap(shift('16:00', '20:00'), shift('16:00', '18:00'))).toBe(true);
    // Vollständig enthalten
    expect(shiftsOverlap(shift('17:00', '17:30'), shift('16:00', '20:00'))).toBe(true);
    // Identisch
    expect(shiftsOverlap(shift('16:00', '18:00'), shift('16:00', '18:00'))).toBe(true);
  });

  it('erkennt weit auseinanderliegende Schichten als überschneidungsfrei', () => {
    expect(shiftsOverlap(shift('08:00', '10:00'), shift('16:00', '18:00'))).toBe(false);
  });

  // Regression: der frühere Zeichenkettenvergleich hielt "9:00" für größer als "10:00",
  // eine echte Überschneidung wäre dadurch unbemerkt durchgerutscht.
  it('vergleicht einstellige Stunden korrekt, nicht als Zeichenkette', () => {
    expect(shiftsOverlap(shift('9:00', '11:00'), shift('10:00', '12:00'))).toBe(true);
    expect('9:00' < '10:00').toBe(false); // so war es vorher kaputt
  });

  it('blockiert nicht, wenn eine Zeitangabe fehlt oder unlesbar ist', () => {
    expect(shiftsOverlap(shift('16:00', '18:00'), { timeFrom: null, timeTo: null })).toBe(false);
    expect(shiftsOverlap(shift('16:00', '18:00'), { timeFrom: 'ganztags', timeTo: '18:00' })).toBe(false);
  });

  it('erlaubt eine abweichende Kulanz als Parameter', () => {
    expect(shiftsOverlap(shift('16:00', '18:00'), shift('17:50', '20:00'), 15)).toBe(false);
    expect(shiftsOverlap(shift('16:00', '18:00'), shift('17:50', '20:00'), 0)).toBe(true);
  });
});
