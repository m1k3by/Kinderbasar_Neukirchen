import { describe, it, expect } from 'vitest';
import { escapeHtml } from '@/app/lib/escapeHtml';

describe('escapeHtml', () => {
  it('maskiert alle fünf HTML-Sonderzeichen', () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe('&#60;a href=&#34;x&#34;&#62;&#39;&#38;&#39;&#60;/a&#62;');
  });

  it('lässt normalen Text unverändert', () => {
    expect(escapeHtml('Jürgen Müller-Lüdenscheidt')).toBe('Jürgen Müller-Lüdenscheidt');
  });
});
