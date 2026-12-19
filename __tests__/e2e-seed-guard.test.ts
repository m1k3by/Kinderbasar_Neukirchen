import { describe, it, expect, vi, afterEach } from 'vitest';

// Der Seed selbst darf hier nie laufen: kein Shell-Aufruf, kein echter Prisma-Client.
const execSyncMock = vi.hoisted(() => vi.fn());
const prismaClientMock = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => ({ execSync: execSyncMock }));
vi.mock('@prisma/client', () => ({ PrismaClient: prismaClientMock }));

import globalSetup, { assertLocalDatabaseUrls } from '@/e2e/seed';

const LOCAL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';

// `prisma db push --accept-data-loss` nutzt directUrl (POSTGRES_URL_NON_POOLING), der
// Prisma-Client danach url (POSTGRES_PRISMA_URL). Fehlt eine in .env.test, greift die aus .env –
// und die zeigt auf die Produktion. Deshalb müssen beide gesetzt und lokal sein.
describe('e2e/seed: assertLocalDatabaseUrls', () => {
  it.each([
    ['127.0.0.1', LOCAL],
    ['localhost', 'postgresql://postgres:postgres@localhost:5432/test?schema=public'],
  ])('lässt beide URLs auf %s durch', (_name, url) => {
    expect(() => assertLocalDatabaseUrls({ POSTGRES_PRISMA_URL: url, POSTGRES_URL_NON_POOLING: url })).not.toThrow();
  });

  it.each([
    ['POSTGRES_PRISMA_URL fehlt', { POSTGRES_URL_NON_POOLING: LOCAL }, /POSTGRES_PRISMA_URL fehlt/],
    ['POSTGRES_URL_NON_POOLING fehlt', { POSTGRES_PRISMA_URL: LOCAL }, /POSTGRES_URL_NON_POOLING fehlt/],
    ['POSTGRES_PRISMA_URL leer', { POSTGRES_PRISMA_URL: '', POSTGRES_URL_NON_POOLING: LOCAL }, /POSTGRES_PRISMA_URL fehlt/],
    [
      'POSTGRES_PRISMA_URL nicht lokal',
      { POSTGRES_PRISMA_URL: 'postgresql://u:p@db.example.com:6543/postgres', POSTGRES_URL_NON_POOLING: LOCAL },
      /POSTGRES_PRISMA_URL zeigt auf db\.example\.com/,
    ],
    [
      'POSTGRES_URL_NON_POOLING nicht lokal',
      { POSTGRES_PRISMA_URL: LOCAL, POSTGRES_URL_NON_POOLING: 'postgresql://u:p@db.example.com:5432/postgres' },
      /POSTGRES_URL_NON_POOLING zeigt auf db\.example\.com/,
    ],
    [
      'localhost nur im Benutzernamen',
      { POSTGRES_PRISMA_URL: LOCAL, POSTGRES_URL_NON_POOLING: 'postgresql://localhost:p@db.example.com:5432/postgres' },
      /POSTGRES_URL_NON_POOLING zeigt auf db\.example\.com/,
    ],
    ['keine URL', { POSTGRES_PRISMA_URL: 'kaputt', POSTGRES_URL_NON_POOLING: LOCAL }, /POSTGRES_PRISMA_URL ist keine gültige URL/],
  ])('bricht ab: %s', (_name, env, message) => {
    expect(() => assertLocalDatabaseUrls(env)).toThrow(message);
  });

  describe('globalSetup', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it('bricht bei nicht lokaler URL vor db push und vor dem ersten Datenbankzugriff ab', async () => {
      vi.stubEnv('E2E_ALLOW_RESET', '1');
      vi.stubEnv('POSTGRES_PRISMA_URL', 'postgresql://u:p@db.example.com:6543/postgres');
      vi.stubEnv('POSTGRES_URL_NON_POOLING', LOCAL);

      await expect(globalSetup()).rejects.toThrow(/POSTGRES_PRISMA_URL zeigt auf db\.example\.com/);

      expect(execSyncMock).not.toHaveBeenCalled();
      expect(prismaClientMock).not.toHaveBeenCalled();
    });
  });

  it('nennt das Passwort aus der URL nicht in der Meldung', () => {
    expect(() =>
      assertLocalDatabaseUrls({ POSTGRES_PRISMA_URL: 'postgresql://u:geheim@db.example.com:6543/postgres', POSTGRES_URL_NON_POOLING: LOCAL })
    ).toThrow(expect.objectContaining({ message: expect.not.stringContaining('geheim') }));
  });
});
