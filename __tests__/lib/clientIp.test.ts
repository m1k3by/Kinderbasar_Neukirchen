import { describe, it, expect } from 'vitest';
import { getClientIp } from '@/app/lib/clientIp';

function requestWith(headers: Record<string, string>): Request {
  return new Request('http://localhost/api/x', { headers });
}

describe('getClientIp', () => {
  it('nimmt den ersten Eintrag der x-forwarded-for-Kette, getrimmt', () => {
    expect(getClientIp(requestWith({ 'x-forwarded-for': ' 203.0.113.7 , 10.0.0.1, 10.0.0.2' }))).toBe('203.0.113.7');
  });

  it('nimmt x-forwarded-for mit genau einem Eintrag unverändert', () => {
    expect(getClientIp(requestWith({ 'x-forwarded-for': '203.0.113.7' }))).toBe('203.0.113.7');
  });

  it('fällt auf x-real-ip zurück, wenn x-forwarded-for fehlt', () => {
    expect(getClientIp(requestWith({ 'x-real-ip': '198.51.100.4' }))).toBe('198.51.100.4');
  });

  it('fällt auf x-real-ip zurück, wenn der erste Eintrag von x-forwarded-for leer ist', () => {
    expect(getClientIp(requestWith({ 'x-forwarded-for': ' , 10.0.0.1', 'x-real-ip': '198.51.100.4' }))).toBe('198.51.100.4');
  });

  it('liefert "unknown" ohne beide Header', () => {
    expect(getClientIp(requestWith({}))).toBe('unknown');
  });
});
