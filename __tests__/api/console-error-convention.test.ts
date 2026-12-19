import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';

// console.error schreibt eine Zeile in ErrorLog (app/lib/errorLog.ts). Alles vor dem ersten
// Doppelpunkt wird dort die Fundstelle, nur ein Error-Objekt unter den Argumenten liefert den
// Stack. Gelesen wird der Code selbst: das fängt auch Stellen, die es noch nicht gibt.

function routesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return routesUnder(p);
    return name === 'route.ts' ? [p] : [];
  });
}

/** `app/api/basars/[id]/route.ts` → `/api/basars/[id]` */
function routePathOf(file: string): string {
  return '/' + file.split(sep).join('/').replace(/^app\//, '').replace(/\/route\.ts$/, '');
}

/** Erstes Argument und der Anfang des zweiten je Aufruf. */
function consoleErrorCalls(src: string): { prefix: string; second: string }[] {
  return [...src.matchAll(/console\.error\(\s*'([^']*)'\s*(?:,\s*([^\s,)]+))?/g)]
    .map(m => ({ prefix: m[1], second: m[2] ?? '' }));
}

// Fehlende Konfiguration: es gibt keinen Error, die Fundstelle steht trotzdem vorn.
const CONFIG_MESSAGES = ['GET /api/cron/mail-queue: CRON_SECRET ist nicht gesetzt'];

describe('Wächter: console.error in app/api/** hält die Konvention ein', () => {
  const routes = routesUnder(join('app', 'api'));

  it('findet die Routen überhaupt', () => {
    expect(routes.length).toBeGreaterThan(50);
  });

  it.each(routes)('%s', (file) => {
    const src = readFileSync(file, 'utf8');
    const path = routePathOf(file);
    // Jeder Aufruf muss mit einem String-Literal beginnen, sonst fehlt er in der Zählung unten.
    expect(consoleErrorCalls(src)).toHaveLength(src.split('console.error(').length - 1);

    for (const { prefix, second } of consoleErrorCalls(src)) {
      if (CONFIG_MESSAGES.includes(prefix)) continue;
      // Optional ein Teilschritt vor "error", etwa 'GET /api/admin/status disk error:'.
      expect(prefix, `${file}: Präfix`).toMatch(new RegExp(`^(GET|POST|PUT|PATCH|DELETE) ${path.replace(/[[\]]/g, '\\$&')}( \\w+)? error:$`));
      // Das Error-Objekt selbst, kein Objektliteral, das nur die Meldung trägt.
      expect(second, `${file}: zweites Argument zu '${prefix}'`).toMatch(/^[A-Za-z_]\w*$/);
    }
  });

  it('app/lib/qr.ts nennt die Funktion als Fundstelle und übergibt den Fehler', () => {
    const calls = consoleErrorCalls(readFileSync(join('app', 'lib', 'qr.ts'), 'utf8'));
    expect(calls).toEqual([
      { prefix: 'generateQR error:', second: 'err' },
      { prefix: 'generateBarcode error:', second: 'err' },
    ]);
  });
});
