import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

describe('env module', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('throws when JWT_SECRET is empty', async () => {
    vi.stubEnv('JWT_SECRET', '');
    await expect(import('@/app/lib/env')).rejects.toThrow('JWT_SECRET');
  });

  // Ob das Geheimnis in Produktion 32 Zeichen hat, ist nicht geprüft. Ein Wurf beim Start
  // nähme dann die ganze Seite vom Netz; deshalb laut melden statt werfen.
  it('meldet ein JWT_SECRET unter 32 Zeichen per console.error, ohne zu werfen', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubEnv('JWT_SECRET', 'x'.repeat(31));

    const { env, MIN_JWT_SECRET_LENGTH } = await import('@/app/lib/env');

    expect(MIN_JWT_SECRET_LENGTH).toBe(32);
    expect(env.JWT_SECRET).toBe('x'.repeat(31));
    expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
    expect(consoleErrorSpy).toHaveBeenCalledWith('env error:', expect.any(Error));
    const message = (consoleErrorSpy.mock.calls[0][1] as Error).message;
    expect(message).toContain('JWT_SECRET');
    expect(message).toContain('32');
    expect(message).not.toContain('x'.repeat(31));
    consoleErrorSpy.mockRestore();
  });

  it('meldet nichts bei einem JWT_SECRET mit genau 32 Zeichen', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubEnv('JWT_SECRET', 'x'.repeat(32));

    await import('@/app/lib/env');

    expect(consoleErrorSpy).not.toHaveBeenCalled();
    consoleErrorSpy.mockRestore();
  });

  it('throws when ADMIN_PASS is empty', async () => {
    vi.stubEnv('ADMIN_PASS', '');
    await expect(import('@/app/lib/env')).rejects.toThrow('ADMIN_PASS');
  });

  it('exports env.ADMIN_USER from process.env', async () => {
    vi.stubEnv('ADMIN_USER', 'myadmin');
    const { env } = await import('@/app/lib/env');
    expect(env.ADMIN_USER).toBe('myadmin');
  });

  it('defaults ADMIN_USER to "admin" when not set', async () => {
    vi.stubEnv('ADMIN_USER', '');
    const { env } = await import('@/app/lib/env');
    expect(env.ADMIN_USER).toBe('admin');
  });

  it('parses SMTP_PORT to a number', async () => {
    vi.stubEnv('SMTP_PORT', '465');
    const { env } = await import('@/app/lib/env');
    expect(env.SMTP_PORT).toBe(465);
    expect(typeof env.SMTP_PORT).toBe('number');
  });

  it('defaults SMTP_PORT to 587', async () => {
    vi.stubEnv('SMTP_PORT', '');
    const { env } = await import('@/app/lib/env');
    expect(env.SMTP_PORT).toBe(587);
  });
});
