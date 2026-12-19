import { describe, it, expect, vi } from 'vitest';
import {
  findRestoreTargetProblem,
  findBackupTableProblem,
  restoreBackup,
} from '@/scripts/restore-lib.mjs';

const LOCAL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const REMOTE_POOLED = 'postgresql://u:p@ep-example-pooler.eu-central-1.aws.neon.tech/db';
const REMOTE_DIRECT = 'postgresql://u:p@ep-example.eu-central-1.aws.neon.tech/db';

// Der Prisma-Client schreibt über url (POSTGRES_PRISMA_URL), nicht über directUrl
// (POSTGRES_URL_NON_POOLING). Geprüft wurde nur die zweite: mit einer lokalen directUrl
// galt das Ziel als lokal, geleert wurde aber die Datenbank hinter der anderen URL.
describe('findRestoreTargetProblem', () => {
  it.each([
    ['beide lokal', { POSTGRES_PRISMA_URL: LOCAL, POSTGRES_URL_NON_POOLING: 'postgresql://p:p@localhost:5432/x' }],
    ['entfernt, Host bestätigt', { POSTGRES_PRISMA_URL: REMOTE_POOLED, POSTGRES_URL_NON_POOLING: REMOTE_DIRECT, RESTORE_ALLOW_REMOTE: 'ep-example-pooler.eu-central-1.aws.neon.tech' }],
  ])('%s: kein Einwand', (_name, env) => {
    expect(findRestoreTargetProblem(env)).toBeNull();
  });

  it('bricht ab, wenn nur directUrl lokal ist und der Client in die Ferne schreibt', () => {
    expect(findRestoreTargetProblem({ POSTGRES_PRISMA_URL: REMOTE_POOLED, POSTGRES_URL_NON_POOLING: LOCAL })).toBe(
      'Ziel ist nicht lokal: POSTGRES_PRISMA_URL zeigt auf ep-example-pooler.eu-central-1.aws.neon.tech. '
        + 'Zum Bestätigen RESTORE_ALLOW_REMOTE=ep-example-pooler.eu-central-1.aws.neon.tech setzen.'
    );
  });

  it('bricht ab, wenn nur der Client lokal ist und directUrl in die Ferne zeigt', () => {
    expect(findRestoreTargetProblem({ POSTGRES_PRISMA_URL: LOCAL, POSTGRES_URL_NON_POOLING: REMOTE_DIRECT })).toMatch(
      /^Ziel ist nicht lokal: POSTGRES_URL_NON_POOLING zeigt auf ep-example\.eu-central-1\.aws\.neon\.tech\./
    );
  });

  // Die alte Bestätigung "1" sagte nichts darüber, welche Datenbank geleert wird.
  it.each(['1', 'ep-example.eu-central-1.aws.neon.tech', 'localhost'])(
    'eine Bestätigung, die nicht den Host des Clients nennt, reicht nicht: %s',
    (confirmation) => {
      expect(findRestoreTargetProblem({
        POSTGRES_PRISMA_URL: REMOTE_POOLED,
        POSTGRES_URL_NON_POOLING: REMOTE_DIRECT,
        RESTORE_ALLOW_REMOTE: confirmation,
      })).toMatch(/^Ziel ist nicht lokal/);
    }
  );

  it.each([
    ['POSTGRES_PRISMA_URL fehlt', { POSTGRES_URL_NON_POOLING: LOCAL }, 'POSTGRES_PRISMA_URL fehlt.'],
    ['POSTGRES_URL_NON_POOLING fehlt', { POSTGRES_PRISMA_URL: LOCAL }, 'POSTGRES_URL_NON_POOLING fehlt.'],
    ['kaputte URL', { POSTGRES_PRISMA_URL: 'kein-url', POSTGRES_URL_NON_POOLING: LOCAL }, 'POSTGRES_PRISMA_URL ist keine gültige URL.'],
  ])('%s: Abbruch', (_name, env, message) => {
    expect(findRestoreTargetProblem(env)).toBe(message);
  });
});

describe('findBackupTableProblem', () => {
  it('nimmt bekannte Modelle an', () => {
    expect(findBackupTableProblem(['Seller', 'Basar'], ['Basar', 'Seller', 'Article'])).toBeNull();
  });

  // Der Name aus der Datei wird zum Property-Zugriff auf den Client. Ein fremder Name wie
  // "$executeRawUnsafe" darf dort nie ankommen.
  it('nennt jeden unbekannten Namen', () => {
    expect(findBackupTableProblem(['Seller', '$executeRawUnsafe', 'Foo'], ['Seller'])).toBe(
      'Unbekannte Tabellen in der Sicherung: $executeRawUnsafe, Foo'
    );
  });
});

describe('restoreBackup', () => {
  function makeClient() {
    const calls: string[] = [];
    const delegate = (name: string) => ({
      deleteMany: vi.fn(async () => { calls.push(`delete ${name}`); return { count: 1 }; }),
      createMany: vi.fn(async ({ data }: { data: unknown[] }) => { calls.push(`create ${name} ${data.length}`); return { count: data.length }; }),
    });
    const tx = { seller: delegate('Seller'), basar: delegate('Basar') };
    const root = {
      seller: delegate('root Seller'),
      basar: delegate('root Basar'),
      $transaction: vi.fn(async (fn: (t: typeof tx) => Promise<void>) => fn(tx)),
    };
    return { root, tx, calls };
  }

  const backup = { tables: { Seller: [{ sellerId: 1 }, { sellerId: 2 }], Basar: [{ id: 'b1' }] } };

  it('leert und füllt in einer Transaktion, Kinder zuerst leeren, Eltern zuerst füllen', async () => {
    const { root, calls } = makeClient();

    await restoreBackup(root, backup, () => {});

    expect(root.$transaction).toHaveBeenCalledTimes(1);
    expect(root.$transaction).toHaveBeenCalledWith(expect.any(Function), { maxWait: 60_000, timeout: 30 * 60_000 });
    expect(calls).toEqual(['delete Basar', 'delete Seller', 'create Seller 2', 'create Basar 1']);
    expect(root.seller.deleteMany).not.toHaveBeenCalled();
    expect(root.seller.createMany).not.toHaveBeenCalled();
  });

  it('schreibt in Blöcken zu 1000 Zeilen', async () => {
    const { root, tx } = makeClient();
    const rows = Array.from({ length: 2001 }, (_, i) => ({ sellerId: i }));

    await restoreBackup(root, { tables: { Seller: rows } }, () => {});

    expect(tx.seller.createMany.mock.calls.map(([arg]) => arg.data.length)).toEqual([1000, 1000, 1]);
  });

  // Prisma rollt die Transaktion zurück, wenn der Callback wirft. Der Test belegt nur, dass
  // der Fehler nicht verschluckt wird; das Zurückrollen selbst leistet die Datenbank.
  it('gibt einen Fehler beim Einfügen weiter', async () => {
    const { root, tx } = makeClient();
    tx.basar.createMany.mockRejectedValueOnce(new Error('Foreign key constraint violated'));

    await expect(restoreBackup(root, backup, () => {})).rejects.toThrow('Foreign key constraint violated');
  });
});
