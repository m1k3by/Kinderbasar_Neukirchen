import { describe, it, expect, vi, beforeEach } from 'vitest';
import { adminToken, sellerToken, cashierToken, expiredToken } from '../helpers/tokens';

// ─── next/headers mock ────────────────────────────────────────────────────────
const cookiesGetMock = vi.hoisted(() => vi.fn());
vi.mock('next/headers', () => ({
  cookies: vi.fn(() => Promise.resolve({ get: cookiesGetMock })),
}));

// ─── Sicherung mock ───────────────────────────────────────────────────────────
// Die Sicherung enthält Passwort-Hashes und Reset-Token. Ohne Admin darf sie nicht einmal
// angefangen werden.
const backupChunksMock = vi.hoisted(() => vi.fn());
vi.mock('@/app/lib/backup', () => ({ backupChunks: backupChunksMock }));

import { GET } from '@/app/api/admin/backup/route';

async function* chunks() {
  yield '{"tables":{';
  yield '}}';
}

describe('GET /api/admin/backup', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    backupChunksMock.mockImplementation(chunks);
  });

  it('returns 401 when no token', async () => {
    cookiesGetMock.mockReturnValue(undefined);
    const res = await GET();
    expect(res.status).toBe(401);
    expect(backupChunksMock).not.toHaveBeenCalled();
  });

  it('returns 401 for an expired token', async () => {
    cookiesGetMock.mockReturnValue({ value: expiredToken() });
    const res = await GET();
    expect(res.status).toBe(401);
    expect(backupChunksMock).not.toHaveBeenCalled();
  });

  it.each([
    ['Verkäufer', () => sellerToken(1234)],
    ['Kassierer', () => cashierToken(5555)],
  ])('returns 403 for %s', async (_name, token) => {
    cookiesGetMock.mockReturnValue({ value: token() });
    const res = await GET();
    expect(res.status).toBe(403);
    expect(backupChunksMock).not.toHaveBeenCalled();
  });

  it('streams the backup as a JSON download for admin', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });

    const res = await GET();

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Disposition')).toMatch(/^attachment; filename="kinderbasar-sicherung-\d{4}-\d{2}-\d{2}\.json"$/);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.text()).toBe('{"tables":{}}');
  });

  // Es gibt nur ein geteiltes Admin-Konto. Die Logzeile hält wenigstens fest, wann eine
  // Sicherung mit allen Passwort-Hashes das Haus verlassen hat.
  it('schreibt eine Audit-Zeile für den Download, ohne Personendaten', async () => {
    cookiesGetMock.mockReturnValue({ value: adminToken() });
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await GET();

    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalledWith('[BACKUP] Download started');
    logSpy.mockRestore();
  });

  it('schreibt ohne Admin keine Audit-Zeile', async () => {
    cookiesGetMock.mockReturnValue({ value: sellerToken(1234) });
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await GET();

    expect(logSpy).not.toHaveBeenCalled();
    logSpy.mockRestore();
  });
});
