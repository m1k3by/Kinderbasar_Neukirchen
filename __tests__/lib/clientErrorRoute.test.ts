import { describe, it, expect } from 'vitest';
import { reportedRoute } from '@/app/lib/clientErrorRoute';

describe('reportedRoute', () => {
  it('ersetzt das Reset-Token durch einen Platzhalter', () => {
    expect(reportedRoute('/password-reset/abc')).toBe('/password-reset/[token]');
  });

  it('ersetzt nur das Token-Segment, nicht was danach kommt', () => {
    expect(reportedRoute('/password-reset/0f3a9c/x')).toBe('/password-reset/[token]/x');
  });

  it('lässt andere Pfade unverändert', () => {
    expect(reportedRoute('/password-reset')).toBe('/password-reset');
    expect(reportedRoute('/admin/basars/b-1')).toBe('/admin/basars/b-1');
  });
});
