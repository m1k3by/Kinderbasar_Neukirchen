import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import zlib from 'zlib';
import {
  buildSettlementPdf,
  summarizeArticles,
  type SettlementPdfArticle,
  type SettlementPdfData,
} from '@/app/lib/settlementPdf';

function article(overrides: Partial<SettlementPdfArticle> = {}): SettlementPdfArticle {
  return {
    title: 'Jeans blau',
    sizeLabel: '110',
    price: 2.5,
    status: 'AVAILABLE',
    soldAt: null,
    ...overrides,
  };
}

describe('summarizeArticles', () => {
  it('leere Liste: alle drei Gruppen sind leer', () => {
    const result = summarizeArticles([]);
    expect(result.offered).toEqual({ count: 0, sum: 0 });
    expect(result.sold.summary).toEqual({ count: 0, sum: 0 });
    expect(result.archive.summary).toEqual({ count: 0, sum: 0 });
  });

  it('nur verkaufte Artikel: Archiv bleibt leer, angeboten = verkauft', () => {
    const articles = [
      article({ status: 'SOLD', price: 2 }),
      article({ status: 'SOLD', price: 3.5 }),
    ];
    const result = summarizeArticles(articles);
    expect(result.offered).toEqual({ count: 2, sum: 5.5 });
    expect(result.sold.summary).toEqual({ count: 2, sum: 5.5 });
    expect(result.archive.summary).toEqual({ count: 0, sum: 0 });
  });

  it('nur unverkaufte Artikel: Verkauft bleibt leer, angeboten = Archiv', () => {
    const articles = [
      article({ status: 'AVAILABLE', price: 4 }),
      article({ status: 'RETURNED', price: 1 }),
    ];
    const result = summarizeArticles(articles);
    expect(result.offered).toEqual({ count: 2, sum: 5 });
    expect(result.sold.summary).toEqual({ count: 0, sum: 0 });
    expect(result.archive.summary).toEqual({ count: 2, sum: 5 });
  });

  it('gemischt: angeboten = verkauft + Archiv, RETURNED zählt zum Archiv wie AVAILABLE', () => {
    const articles = [
      article({ status: 'SOLD', price: 3 }),
      article({ status: 'AVAILABLE', price: 2 }),
      article({ status: 'RETURNED', price: 1.5 }),
      article({ status: 'SOLD', price: 4 }),
    ];
    const result = summarizeArticles(articles);
    expect(result.offered).toEqual({ count: 4, sum: 10.5 });
    expect(result.sold.summary).toEqual({ count: 2, sum: 7 });
    expect(result.archive.summary).toEqual({ count: 2, sum: 3.5 });
    // Konsistenzregel: angeboten = verkauft + Archiv
    expect(result.offered.count).toBe(result.sold.summary.count + result.archive.summary.count);
    expect(result.offered.sum).toBeCloseTo(result.sold.summary.sum + result.archive.summary.sum, 6);
    // RETURNED landet im Archiv-Array, nicht in einer eigenen Gruppe
    expect(result.archive.articles.map(a => a.status).sort()).toEqual(['AVAILABLE', 'RETURNED']);
  });
});

function baseData(overrides: Partial<SettlementPdfData> = {}): SettlementPdfData {
  return {
    basarTitle: 'Frühjahrsbasar 2026',
    commissionPercent: 20,
    sellerNr: 9001,
    sellerName: 'Max Muster',
    generatedAt: '2026-08-16T10:00:00.000Z',
    grossRevenue: 7,
    commissionAmount: 1.4,
    entryFeeAmount: 2,
    netPayout: 3.6,
    articles: [
      article({ status: 'SOLD', price: 3, title: 'Jeans blau', sizeLabel: '110', soldAt: '2026-08-16T09:15:00.000Z' }),
      article({ status: 'SOLD', price: 4, title: 'Pullover rot', sizeLabel: '116', soldAt: '2026-08-16T09:30:00.000Z' }),
      article({ status: 'AVAILABLE', price: 2, title: 'Schuhe', sizeLabel: '28' }),
      article({ status: 'RETURNED', price: 1.5, title: 'Mütze', sizeLabel: null }),
    ],
    ...overrides,
  };
}

async function pdfBuffer(doc: ReturnType<typeof buildSettlementPdf>) {
  return Buffer.from(doc.output('arraybuffer'));
}

/** Alle Text-Anzeigeoperationen aus allen Content-Streams zusammengefasst. */
function allContent(buf: Buffer): string {
  const re = /stream\r?\n/g;
  const raw = buf.toString('latin1');
  let m: RegExpExecArray | null;
  let out = '';
  while ((m = re.exec(raw)) !== null) {
    const start = m.index + m[0].length;
    const end = raw.indexOf('endstream', start);
    if (end < 0) continue;
    try {
      out += zlib.inflateSync(buf.subarray(start, end)).toString('latin1');
    } catch {
      /* kein Flate-Stream */
    }
  }
  return out;
}

describe('buildSettlementPdf – Struktur', () => {
  it('ist ein A4-PDF', async () => {
    const doc = buildSettlementPdf(baseData());
    const buf = await pdfBuffer(doc);
    expect(buf.subarray(0, 5).toString()).toBe('%PDF-');
    const mediaBox = buf.toString('latin1').match(/\/MediaBox\s*\[([^\]]*)\]/)![1];
    const [, , w, h] = mediaBox.trim().split(/\s+/).map(Number);
    expect(w).toBeCloseTo(595.2756, 1);
    expect(h).toBeCloseTo(841.8898, 1);
  });

  it('setzt /PrintScaling /None', async () => {
    const buf = await pdfBuffer(buildSettlementPdf(baseData()));
    expect(buf.toString('latin1')).toContain('/PrintScaling /None');
  });

  it('nutzt nur Helvetica, keine eingebetteten Fonts', async () => {
    const buf = await pdfBuffer(buildSettlementPdf(baseData()));
    const raw = buf.toString('latin1');
    expect(raw).not.toMatch(/\/FontFile\d?/);
    expect(raw).toContain('/Helvetica');
  });
});

describe('buildSettlementPdf – Inhalt', () => {
  it('enthält die Übersichtszahlen: angeboten = verkauft + Archiv', async () => {
    const data = baseData();
    const buf = await pdfBuffer(buildSettlementPdf(data));
    const content = allContent(buf);
    // 4 angeboten, 2 verkauft (7 €), 2 Archiv (3,50 €)
    expect(content).toContain('Angeboten: 4 Artikel');
    expect(content).toContain('Verkauft: 2 Artikel');
    expect(content).toContain('Zurück ins Archiv: 2 Artikel');
    expect(content).toContain('7,00 \x80'); // WinAnsi € = 0x80, Summe der verkauften Artikel
    expect(content).toContain('3,50 \x80'); // Summe der Archiv-Artikel
  });

  it('zeigt Kopf, Zusammenfassung und die Tabelle der verkauften Artikel', async () => {
    const data = baseData();
    const buf = await pdfBuffer(buildSettlementPdf(data));
    const content = allContent(buf);
    expect(content).toContain('Abrechnung Kinderbasar');
    expect(content).toContain(data.basarTitle);
    expect(content).toContain(`Verk\xe4ufer: ${data.sellerName}`);
    // Nummer zusätzlich links unter dem Namen, nicht nur groß oben rechts.
    expect(content).toContain(`Verk\xe4ufernummer: ${data.sellerNr}`);
    expect(content).toContain('VERK\xc4UFERNUMMER');
    expect(content).toContain(`#${data.sellerNr}`);
    expect(content).toContain('ZUSAMMENFASSUNG');
    expect(content).toContain('\xdcBERSICHT');
    // jsPDF escaped runde Klammern im PDF-Textstring als \( \)
    expect(content).toContain('VERKAUFTE ARTIKEL \\(2\\)');
    // Die Einzelliste der unverkauften Artikel ist entfallen (zu lang, 18.10.2026).
    expect(content).not.toContain('ZUR\xdcCK INS ARCHIV');
    expect(content).toContain('Verkaufserl\xf6s:');
    expect(content).toContain('Auszahlung:');
    // „Brutto"/„Netto" lesen sich wie Mehrwertsteuer, die es hier nicht gibt. Die beiden
    // Negativ-Zusicherungen sind der eigentliche Nachweis: 'Auszahlung:' allein wuerde auch
    // in 'Netto-Auszahlung:' stecken und der Test bliebe gruen, waere die Aenderung weg.
    expect(content).not.toContain('Brutto');
    expect(content).not.toContain('Netto');
    expect(content).toContain('3,60 \x80');
  });

  // Der Auszahlbetrag ist auf 10 Cent gerundet (app/lib/payout.ts). Stuende nur er auf dem
  // Blatt, ginge die Rechnung darueber sichtbar nicht auf. Die Zeile „Ergebnis" zeigt das
  // exakte Zwischenergebnis – und erscheint nur dann, sonst waere sie eine Wiederholung.
  it('zeigt das exakte Ergebnis, wenn der Auszahlbetrag gerundet wurde', async () => {
    // 7,00 − 1,40 − 2,00 = 3,60 → schon glatt, keine Zwischenzeile.
    const glatt = allContent(await pdfBuffer(buildSettlementPdf(baseData())));
    expect(glatt).not.toContain('Ergebnis:');

    // 7,72 − 1,54 = 6,18 → ausgezahlt 6,20, also beide Zeilen.
    const gerundet = allContent(await pdfBuffer(buildSettlementPdf(baseData({
      grossRevenue: 7.72,
      commissionAmount: 1.54,
      entryFeeAmount: 0,
      netPayout: 6.2,
    }))));
    expect(gerundet).toContain('Ergebnis:');
    expect(gerundet).toContain('6,18 \x80'); // exaktes Ergebnis
    expect(gerundet).toContain('6,20 \x80'); // gerundeter Auszahlbetrag
  });

  // Der eigentliche Nachweis, dass die Archivliste weg ist: Überschriften lassen sich
  // umbenennen, Titel nicht. Unverkaufte Artikel tauchen nur noch als Zahl auf.
  it('listet unverkaufte Artikel nicht mehr einzeln auf, verkaufte schon', async () => {
    const content = allContent(await pdfBuffer(buildSettlementPdf(baseData())));
    expect(content).toContain('Jeans blau');   // verkauft
    expect(content).toContain('Pullover rot'); // verkauft
    expect(content).not.toContain('Schuhe');   // AVAILABLE
    expect(content).not.toContain('M\xfctze');  // RETURNED
    expect(content).toContain('Zur\xfcck ins Archiv: 2 Artikel'); // als Zahl bleibt es
  });

  it('leere Artikellisten zeigen die Hinweistexte', async () => {
    const data = baseData({ articles: [] });
    const buf = await pdfBuffer(buildSettlementPdf(data));
    const content = allContent(buf);
    expect(content).toContain('Keine Artikel verkauft.');
    expect(content).not.toContain('Keine Artikel gehen zur\xfcck ins Archiv.');
    expect(content).toContain('Angeboten: 0 Artikel');
  });

  it('kürzt lange Artikeltitel wie im bisherigen Verkäufer-PDF', async () => {
    const longTitle = 'Ein sehr sehr sehr sehr sehr sehr sehr langer Artikeltitel';
    const data = baseData({
      articles: [article({ status: 'SOLD', title: longTitle, price: 1 })],
    });
    const buf = await pdfBuffer(buildSettlementPdf(data));
    const content = allContent(buf);
    expect(content).toContain(longTitle.substring(0, 38) + '\x85');
    expect(content).not.toContain(longTitle);
  });

  it('wiederholt die Tabellenkopfzeile bei Seitenumbruch innerhalb einer Tabelle', async () => {
    const manySold: SettlementPdfArticle[] = Array.from({ length: 40 }, (_, i) =>
      article({ status: 'SOLD', title: `Artikel ${i}`, price: 1, soldAt: '2026-08-16T09:00:00.000Z' })
    );
    const data = baseData({ articles: manySold });
    const buf = await pdfBuffer(buildSettlementPdf(data));
    const raw = buf.toString('latin1');
    // Mehrere Seiten erzeugt
    expect((raw.match(/\/Type\s*\/Page[^s]/g) ?? []).length).toBeGreaterThan(1);
    const content = allContent(buf);
    // Die Spaltenkopf-Beschriftung "Beschreibung" muss mehrfach vorkommen – einmal pro Seite
    // mit fortgesetzter Tabelle.
    const occurrences = content.split('Beschreibung').length - 1;
    expect(occurrences).toBeGreaterThan(1);
  });

  // Vercel läuft in UTC. Die Prozesszeitzone wird deshalb auf UTC gestellt: ohne feste
  // Zeitzone im Code stünde dann die UTC-Uhrzeit auf dem Blatt.
  describe('in deutscher Zeit, unabhängig von der Zeitzone des Servers', () => {
    const originalTz = process.env.TZ;
    beforeEach(() => { process.env.TZ = 'UTC'; });
    afterEach(() => { process.env.TZ = originalTz; });

    it('schreibt die Verkaufsuhrzeit in deutscher Zeit (Sommerzeit: UTC+2)', async () => {
      const data = baseData({
        articles: [article({ status: 'SOLD', price: 3, soldAt: '2026-08-16T09:15:00.000Z' })],
      });
      const content = allContent(await pdfBuffer(buildSettlementPdf(data)));
      expect(content).toContain('(11:15)');
      expect(content).not.toContain('(09:15)');
    });

    it('schreibt das Erstelldatum in deutscher Zeit (Silvester 23:30 UTC ist schon Neujahr)', async () => {
      const data = baseData({ generatedAt: '2026-12-31T23:30:00.000Z' });
      const content = allContent(await pdfBuffer(buildSettlementPdf(data)));
      expect(content).toContain('Erstellt: 1.1.2027');
    });
  });
});
