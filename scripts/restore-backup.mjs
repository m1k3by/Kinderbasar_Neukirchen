#!/usr/bin/env node
/**
 * Spielt eine Sicherung aus `GET /api/admin/backup` zurück.
 *
 *   node scripts/restore-backup.mjs sicherung.json
 *
 * Läuft bewusst **lokal und nicht aus der Oberfläche**. Eine Schaltfläche, die die
 * Produktivdatenbank leert, ist genau die Art nicht umkehrbarer Handlung, gegen die
 * `.claude/guard.js` existiert – ein Fehlklick am Basartag wäre nicht reparierbar.
 *
 * Zwei Riegel, beide über Umgebungsvariablen und nicht im Skript abschaltbar:
 *   RESTORE_ALLOW_WIPE=1            – bestätigt, dass die Zieltabellen geleert werden dürfen.
 *   RESTORE_ALLOW_REMOTE=<Host>     – zusätzlich nötig, wenn eine der beiden Datenbank-URLs
 *                                     nicht lokal ist; nennt den Host aus POSTGRES_PRISMA_URL.
 *
 * Der zweite Riegel ist eine Schwelle, keine Mauer: im Ernstfall *ist* das Ziel die
 * entfernte Datenbank. Er soll nur verhindern, dass ein Übungslauf versehentlich
 * dorthin geht. Prüfungen und Schreiblauf stehen in scripts/restore-lib.mjs.
 *
 * Bekannte Abweichung: Spalten mit `@updatedAt` (`Basar.updatedAt`,
 * `SellerArticle.updatedAt`) setzt Prisma beim Einfügen auf „jetzt". Der ursprüngliche
 * Zeitstempel geht verloren, alle fachlich genutzten Daten bleiben erhalten.
 */
import { readFileSync } from 'node:fs';
import { PrismaClient, Prisma } from '@prisma/client';
import { findRestoreTargetProblem, findBackupTableProblem, restoreBackup } from './restore-lib.mjs';

const file = process.argv[2];
if (!file) {
  console.error('Aufruf: node scripts/restore-backup.mjs <sicherung.json>');
  process.exit(1);
}

if (process.env.RESTORE_ALLOW_WIPE !== '1') {
  console.error('Abbruch: Dieses Skript LEERT alle Tabellen, bevor es einfügt.');
  console.error('Wenn das gewollt ist: RESTORE_ALLOW_WIPE=1 setzen.');
  process.exit(1);
}
const targetProblem = findRestoreTargetProblem(process.env);
if (targetProblem) {
  console.error(`Abbruch: ${targetProblem}`);
  process.exit(1);
}

// Komplett einlesen und parsen, bevor irgendetwas geleert wird. Eine abgebrochene
// Sicherung endet ohne das schließende `}}` – dann scheitert JSON.parse hier, und die
// Zieldatenbank ist noch unberührt. Erst prüfen, dann löschen.
// `{"$base64": …}` ist eine Bytes-Spalte (Post.fileData), siehe bytesReplacer in app/lib/backup.ts.
const backup = JSON.parse(readFileSync(file, 'utf8'), (_key, value) =>
  value && typeof value === 'object' && typeof value.$base64 === 'string'
    ? Buffer.from(value.$base64, 'base64')
    : value,
);
if (backup.format !== 1 || !backup.tables) {
  console.error('Abbruch: Datei sieht nicht wie eine Sicherung dieses Systems aus.');
  process.exit(1);
}
const tableProblem = findBackupTableProblem(Object.keys(backup.tables), Object.values(Prisma.ModelName));
if (tableProblem) {
  console.error(`Abbruch: ${tableProblem}`);
  process.exit(1);
}

const prisma = new PrismaClient();

try {
  console.log(`Sicherung vom ${backup.createdAt}`);
  for (const name of Object.keys(backup.tables)) console.log(`  ${name}: ${backup.tables[name].length}`);

  await restoreBackup(prisma, backup);

  console.log('Fertig.');
} finally {
  await prisma.$disconnect();
}
