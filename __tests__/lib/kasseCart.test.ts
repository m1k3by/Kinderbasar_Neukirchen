import { describe, it, expect } from 'vitest';
import {
  cartKey, serializeCart, parseCart, withoutPending, unbookedItems, cacheScanDecision,
  rejectedSyncAction, acceptedSyncOutcome, cashBalance, parseCartTxId,
  type ScannedArticle,
} from '@/app/lib/kasseCart';

// Rückgeldfeld der Kasse: bei zu wenig Geld muss "Zu wenig" erscheinen, nicht "Rückgeld 0,00".
describe('kasseCart: Rückgeld oder Fehlbetrag', () => {
  it('10 € gegeben bei 12,50 € Summe → 2,50 € zu wenig', () => {
    expect(cashBalance('10', 12.5)).toEqual({ kind: 'short', amount: 2.5 });
  });

  it('20 € gegeben bei 12,50 € Summe → 7,50 € Rückgeld', () => {
    expect(cashBalance('20', 12.5)).toEqual({ kind: 'change', amount: 7.5 });
  });

  it('genau passend → 0,00 € Rückgeld, auch bei Fließkomma-Summen', () => {
    expect(cashBalance('0.3', 0.1 + 0.2)).toEqual({ kind: 'change', amount: 0 });
  });

  it.each(['', '  ', 'abc'])('leere oder unlesbare Eingabe %j → keine Anzeige', (input) => {
    expect(cashBalance(input, 12.5)).toBeNull();
  });
});

// Ein abgelehnter Offline-Vorgang ist kassiertes Geld ohne Buchung. Bleibt er bei einer
// endgültigen Ablehnung (Basar geschlossen) einfach "ausstehend", sieht niemand, warum.
describe('kasseCart: abgelehnte Antwort beim Offline-Sync', () => {
  it('401: Anmeldung abgelaufen, Vorgang bleibt unverändert', () => {
    expect(rejectedSyncAction(401)).toBe('relogin');
  });

  it.each([400, 403, 404, 409, 422])('%i: der Server nimmt ihn nie an – zur manuellen Prüfung', (status) => {
    expect(rejectedSyncAction(status)).toBe('review');
  });

  it.each([500, 502, 503, 504])('%i: später erneut versuchen', (status) => {
    expect(rejectedSyncAction(status)).toBe('retry');
  });
});

const item = (qr: string, over: Partial<ScannedArticle> = {}): ScannedArticle => ({
  id: `id-${qr}`, title: `Artikel ${qr}`, price: 2.5, salePrice: 2.5, sellerId: 1001,
  sellerName: 'Muster', qrCode: qr, basarId: 'b1', ...over,
});

describe('kasseCart: Speicherformat', () => {
  it('Schlüssel gilt pro Basar, nicht pro Nutzer', () => {
    expect(cartKey('b1')).toBe('kasse-cart-b1');
  });

  it('Rundlauf serialize → JSON → parse liefert dieselben Positionen', () => {
    const items = [item('A'), item('B', { sizeLabel: '104' })];
    const stored = JSON.parse(JSON.stringify(serializeCart('b1', items, null, 123)));
    expect(stored).toMatchObject({ v: 1, basarId: 'b1', savedAt: 123 });
    expect(parseCart(stored, 'b1')).toEqual([
      { ...items[0], sizeLabel: undefined },
      items[1],
    ]);
  });

  it('verwirft einen Stand eines anderen Basars', () => {
    expect(parseCart(serializeCart('b2', [item('A', { basarId: 'b2' })]), 'b1')).toEqual([]);
    // Wrapper eines fremden Basars, Positionen tragen aber zufällig die richtige basarId.
    expect(parseCart(serializeCart('b2', [item('A')]), 'b1')).toEqual([]);
  });

  it.each([undefined, null, 'text', 42, [], {}, { v: 2, basarId: 'b1', items: [] }, { v: 1, basarId: 'b1', items: 'x' }])(
    'falsches Format %j → leer, keine Ausnahme',
    (raw) => { expect(parseCart(raw, 'b1')).toEqual([]); },
  );

  it('verwirft kaputte Positionen einzeln und behält die guten', () => {
    const raw = {
      v: 1, basarId: 'b1', savedAt: 1,
      items: [item('OK'), null, 'x', { ...item('P1'), price: '2.5' }, { ...item('P2'), qrCode: '' }, item('FREMD', { basarId: 'b9' }), { title: 'ohne id' }],
    };
    expect(parseCart(raw, 'b1').map(i => i.qrCode)).toEqual(['OK']);
  });

  it('entfernt doppelte QR-Codes', () => {
    expect(parseCart(serializeCart('b1', [item('A'), item('A')]), 'b1')).toHaveLength(1);
  });
});

// Die clientTxId eines begonnenen Kassiervorgangs überlebt das Neuladen mit dem Warenkorb.
// Sonst schickt die Kasse danach eine neue Id, und der Server meldet die schon gebuchten
// Positionen als "Bereits verkauft".
describe('kasseCart: clientTxId mit dem Warenkorb', () => {
  it('Rundlauf: gespeicherte clientTxId kommt zurück', () => {
    const stored = JSON.parse(JSON.stringify(serializeCart('b1', [item('A')], 'tx-1')));
    expect(parseCartTxId(stored, 'b1')).toBe('tx-1');
  });

  it('kein laufender Vorgang → null', () => {
    expect(parseCartTxId(serializeCart('b1', [item('A')]), 'b1')).toBeNull();
  });

  it.each([undefined, null, 'text', { v: 1, basarId: 'b1', items: [], clientTxId: 42 }, { v: 2, basarId: 'b1', items: [], clientTxId: 'tx-1' }])(
    'falsches Format %j → null',
    (raw) => { expect(parseCartTxId(raw, 'b1')).toBeNull(); },
  );

  it('verwirft die clientTxId eines anderen Basars', () => {
    expect(parseCartTxId(serializeCart('b2', [item('A', { basarId: 'b2' })], 'tx-1'), 'b1')).toBeNull();
  });
});

describe('kasseCart: Offline-Vorgänge', () => {
  it('filtert Positionen heraus, die schon in einem pending-sale liegen', () => {
    const out = withoutPending([item('A'), item('B'), item('C')], new Set(['B']));
    expect(out.map(i => i.qrCode)).toEqual(['A', 'C']);
  });
});

describe('kasseCart: Teilfehler beim Kassieren', () => {
  const cart = [item('A'), item('B'), item('C')];

  it('alles gebucht → Warenkorb leer', () => {
    expect(unbookedItems(cart, [{ success: true }, { success: true }, { success: true }])).toEqual([]);
  });

  it('nur nicht gebuchte Positionen bleiben', () => {
    const results = [{ success: true }, { error: 'Bereits verkauft' },{ success: true }];
    expect(unbookedItems(cart, results).map(i => i.qrCode)).toEqual(['B']);
  });

  it('fehlendes Ergebnis zählt als nicht gebucht (Geld nie still verlieren)', () => {
    expect(unbookedItems(cart, [{ success: true }]).map(i => i.qrCode)).toEqual(['B', 'C']);
  });
});

// Ein 200 ohne lesbare Ergebnisliste galt als „alles gebucht": der Vorgang wurde gelöscht,
// obwohl niemand wusste, ob das Geld gebucht war.
describe('kasseCart: 200-Antwort beim Offline-Sync', () => {
  const items = [item('A'), item('B')];

  // Ein Vorgang ohne eigene clientTxId kann seine erste Buchung nicht wiedererkennen: der
  // Server meldet sie als "Bereits verkauft".
  it('ohne eigene clientTxId: alle gebucht oder bereits verkauft → booked', () => {
    expect(acceptedSyncOutcome(items, { results: [{ success: true }, { error: 'Bereits verkauft' }] }, false)).toEqual({ kind: 'booked' });
  });

  // Mit eigener clientTxId meldet der Server die eigene frühere Buchung als Erfolg. "Bereits
  // verkauft" heißt dann: jemand anderes hat den Artikel gebucht, das Geld liegt trotzdem
  // in dieser Kasse.
  it('mit eigener clientTxId: bereits verkauft → review mit dieser Position und dem Grund', () => {
    const out = acceptedSyncOutcome(items, { results: [{ success: true }, { error: 'Bereits verkauft' }] }, true);
    expect(out).toEqual({ kind: 'review', items: [items[1]], reason: 'Bereits verkauft' });
  });

  it('nicht gefunden → review mit genau dieser Position und dem Grund des Servers', () => {
    const out = acceptedSyncOutcome(items, { results: [{ success: true }, { error: 'Artikel nicht gefunden' }] }, true);
    expect(out).toEqual({ kind: 'review', items: [items[1]], reason: 'Artikel nicht gefunden' });
  });

  it('mehrere abgelehnte Positionen: jeder Grund einmal', () => {
    const three = [item('A'), item('B'), item('C')];
    const out = acceptedSyncOutcome(three, {
      results: [{ error: 'Verkäufer 1234 ist für diesen Basar nicht angemeldet' }, { error: 'Artikel nicht gefunden' }, { error: 'Artikel nicht gefunden' }],
    }, true);
    expect(out.kind === 'review' && out.reason).toBe('Verkäufer 1234 ist für diesen Basar nicht angemeldet; Artikel nicht gefunden');
  });

  it.each([
    ['unlesbarer Body', null],
    ['keine Ergebnisliste', {}],
    ['Ergebnisliste kein Array', { results: 'ok' }],
    ['leere Ergebnisliste', { results: [] }],
    ['zu kurze Ergebnisliste', { results: [{ success: true }] }],
    ['zu lange Ergebnisliste', { results: [{ success: true }, { success: true }, { success: true }] }],
  ])('%s → review mit allen Positionen und Grund', (_case, data) => {
    const out = acceptedSyncOutcome(items, data, true);
    expect(out.kind).toBe('review');
    if (out.kind !== 'review') return;
    expect(out.items.map(i => i.qrCode)).toEqual(['A', 'B']);
    expect(out.reason).toMatch(/Antwort/);
  });
});

describe('kasseCart: Scan ohne Server', () => {
  it('nicht im Cache → unknown', () => { expect(cacheScanDecision(undefined)).toBe('unknown'); });
  it('SOLD laut Cache → sold', () => { expect(cacheScanDecision({ status: 'SOLD' })).toBe('sold'); });
  it('AVAILABLE/RETURNED/ohne Status → use', () => {
    expect(cacheScanDecision({ status: 'AVAILABLE' })).toBe('use');
    expect(cacheScanDecision({ status: 'RETURNED' })).toBe('use');
    expect(cacheScanDecision({})).toBe('use');
  });
});
