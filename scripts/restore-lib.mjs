/**
 * Prüfungen und Schreiblauf für scripts/restore-backup.mjs. Eigene Datei ohne Seiteneffekte,
 * damit vitest sie ohne Datenbank laden kann.
 */

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);
const CHUNK = 1000;

/**
 * Beide URLs aus prisma/schema.prisma müssen lokal sein: der Client schreibt über
 * POSTGRES_PRISMA_URL, Migrationen gehen über POSTGRES_URL_NON_POOLING.
 * Ist eine entfernt, muss RESTORE_ALLOW_REMOTE den Host nennen, in den der Client schreibt.
 * @param {Record<string, string | undefined>} env
 * @returns {string | null} Grund für den Abbruch, oder null
 */
export function findRestoreTargetProblem(env) {
  const hosts = {};
  for (const name of ['POSTGRES_PRISMA_URL', 'POSTGRES_URL_NON_POOLING']) {
    const url = env[name];
    if (!url) return `${name} fehlt.`;
    try {
      hosts[name] = new URL(url).hostname;
    } catch {
      return `${name} ist keine gültige URL.`;
    }
  }

  const remote = Object.entries(hosts).find(([, host]) => !LOCAL_HOSTS.has(host));
  if (!remote) return null;

  const writeHost = hosts.POSTGRES_PRISMA_URL;
  if (env.RESTORE_ALLOW_REMOTE === writeHost) return null;
  return `Ziel ist nicht lokal: ${remote[0]} zeigt auf ${remote[1]}. `
    + `Zum Bestätigen RESTORE_ALLOW_REMOTE=${writeHost} setzen.`;
}

/**
 * Die Namen aus der Datei werden zum Property-Zugriff auf den Prisma-Client.
 * @param {string[]} tableNames
 * @param {string[]} modelNames Werte von Prisma.ModelName
 * @returns {string | null}
 */
export function findBackupTableProblem(tableNames, modelNames) {
  const unknown = tableNames.filter((name) => !modelNames.includes(name));
  return unknown.length ? `Unbekannte Tabellen in der Sicherung: ${unknown.join(', ')}` : null;
}

const modelOf = (name) => name[0].toLowerCase() + name.slice(1);

/**
 * Leert und füllt alle Tabellen der Sicherung in einer Transaktion: scheitert eine Zeile,
 * bleibt die Datenbank wie vorher. Die Reihenfolge der Datei ist Eltern vor Kindern
 * (app/lib/backup.ts); geleert wird umgekehrt.
 */
export async function restoreBackup(prisma, backup, log = console.log) {
  const tableNames = Object.keys(backup.tables);
  await prisma.$transaction(async (tx) => {
    for (const name of [...tableNames].reverse()) {
      const { count } = await tx[modelOf(name)].deleteMany({});
      if (count) log(`geleert  ${name}: ${count}`);
    }
    for (const name of tableNames) {
      const rows = backup.tables[name];
      for (let i = 0; i < rows.length; i += CHUNK) {
        await tx[modelOf(name)].createMany({ data: rows.slice(i, i + CHUNK) });
      }
      if (rows.length) log(`geladen  ${name}: ${rows.length}`);
    }
  }, { maxWait: 60_000, timeout: 30 * 60_000 });
}
