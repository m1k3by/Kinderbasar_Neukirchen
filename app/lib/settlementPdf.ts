import { jsPDF } from 'jspdf';

/**
 * Abrechnungs-PDF – serverseitiger Ersatz für die zwei früheren Client-Generatoren in
 * app/seller/basars/[id]/page.tsx und app/admin/basars/[id]/abrechnung/page.tsx.
 *
 * Wie bei app/lib/labels.ts gilt: absolute mm-Koordinaten, nur PDF-Standardfonts
 * (Helvetica), kein Textfluss durch die Engine. Anders als beim Etikettenbogen ist hier
 * kein vorgestanzter Bogen im Spiel, die Millimeter-Disziplin dient trotzdem der
 * Reproduzierbarkeit über Geräte hinweg.
 *
 * Keine Prisma-Importe. Der Generator rechnet nur mit number; Decimal-Spalten wandelt
 * buildSettlementPdfData, bevor gezeichnet wird.
 */

export interface SettlementPdfArticle {
  title: string;
  sizeLabel?: string | null;
  price: number;
  status: 'AVAILABLE' | 'SOLD' | 'RETURNED';
  soldAt?: string | null; // ISO
}

export interface SettlementPdfData {
  basarTitle: string;
  commissionPercent: number;
  sellerNr: number;
  sellerName: string;
  generatedAt: string; // ISO
  grossRevenue: number;
  commissionAmount: number;
  entryFeeAmount: number;
  netPayout: number;
  articles: SettlementPdfArticle[];
}

interface ArticleGroupSummary {
  count: number;
  sum: number;
}

export interface SummarizedArticles {
  offered: ArticleGroupSummary;
  sold: { summary: ArticleGroupSummary; articles: SettlementPdfArticle[] };
  /** Nicht verkaufte Artikel (AVAILABLE + RETURNED zusammen) – gehen ins persönliche Archiv zurück. */
  archive: { summary: ArticleGroupSummary; articles: SettlementPdfArticle[] };
}

const sumPrice = (articles: SettlementPdfArticle[]) => articles.reduce((s, a) => s + a.price, 0);

/**
 * Fachliche Kernregel (vom Nutzer bestätigt, siehe app/api/seller-articles/route.ts:37-39):
 * Angeboten = Verkauft + Archiv. Archiv sind alle Artikel mit status !== 'SOLD' – AVAILABLE
 * und RETURNED werden NICHT getrennt ausgewiesen, sondern als ein Block, weil für die
 * Übernahme in den nächsten Basar nur "verkauft oder nicht" entscheidet.
 *
 * Eigenständig exportiert und getestet, weil hier der einzige fachliche Kern des PDFs steckt –
 * der Rest ist reines Layout.
 */
export function summarizeArticles(articles: SettlementPdfArticle[]): SummarizedArticles {
  const sold = articles.filter(a => a.status === 'SOLD');
  const archive = articles.filter(a => a.status !== 'SOLD');
  return {
    offered: { count: articles.length, sum: sumPrice(articles) },
    sold: { summary: { count: sold.length, sum: sumPrice(sold) }, articles: sold },
    archive: { summary: { count: archive.length, sum: sumPrice(archive) }, articles: archive },
  };
}

const fmt = (n: number) => n.toFixed(2).replace('.', ',');
const fmtPrice = (n: number) => `${fmt(n)} €`;

/** Lange Titel wie im bisherigen Verkäufer-PDF auf zwei Zeilen kürzen. */
const shortTitle = (title: string) => (title.length > 40 ? title.substring(0, 38) + '…' : title);

const mL = 18; // linker Rand
const mR = 192; // rechter Rand

interface TableColumn {
  label: string;
  x: number;
  align?: 'right';
}

/** Zeichnet die Kopfzeile einer Tabelle und liefert die y-Position der ersten Datenzeile. */
function drawTableHeader(doc: jsPDF, y: number, columns: TableColumn[]): number {
  doc.setFillColor(243, 244, 246);
  doc.rect(mL, y - 5, mR - mL, 7, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(0);
  for (const col of columns) {
    doc.text(col.label, col.x, y, col.align ? { align: col.align } : undefined);
  }
  let ny = y + 2;
  doc.setDrawColor(200);
  doc.line(mL, ny, mR, ny);
  ny += 5;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  return ny;
}

function ensurePageBreak(doc: jsPDF, y: number): number {
  if (y > 272) {
    doc.addPage();
    return 20;
  }
  return y;
}

/**
 * Rendert eine der beiden Artikeltabellen (verkauft / zurück ins Archiv) inklusive
 * Seitenumbruch. Bei Umbruch innerhalb der Tabelle wird die Kopfzeile auf der neuen Seite
 * wiederholt – das fehlte im bisherigen Client-Code.
 */
function drawArticleTable(
  doc: jsPDF,
  startY: number,
  title: string,
  emptyMessage: string,
  columns: TableColumn[],
  rows: SettlementPdfArticle[],
  renderRow: (row: SettlementPdfArticle, index: number, y: number) => void,
  totalsSum: number
): number {
  let y = ensurePageBreak(doc, startY);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(130);
  doc.text(title, mL, y);
  doc.setTextColor(0);
  y += 7;

  if (rows.length === 0) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(10);
    doc.setTextColor(160);
    doc.text(emptyMessage, mL, y);
    doc.setTextColor(0);
    return y + 10;
  }

  y = drawTableHeader(doc, y, columns);

  rows.forEach((row, i) => {
    if (y > 272) {
      doc.addPage();
      y = drawTableHeader(doc, 20, columns);
    }
    if (i % 2 === 0) {
      doc.setFillColor(249, 250, 251);
      doc.rect(mL, y - 4.5, mR - mL, 7, 'F');
    }
    renderRow(row, i, y);
    y += 7;
  });

  doc.setDrawColor(180);
  doc.line(mL, y, mR, y);
  y += 6;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  const descColumn = columns.find(c => c.label === 'Beschreibung');
  doc.text(`${rows.length} Artikel gesamt`, descColumn?.x ?? mL + 12, y);
  const priceColumn = columns[columns.length - 1];
  doc.text(fmtPrice(totalsSum), priceColumn.x, y, priceColumn.align ? { align: priceColumn.align } : undefined);

  return y + 14;
}

/** Leeres Abrechnungsdokument mit den in CLAUDE.md vorgeschriebenen Einstellungen. */
export function newSettlementDoc(): jsPDF {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
  doc.viewerPreferences({ PrintScaling: 'None' });
  return doc;
}

/**
 * Rendert die Abrechnung eines Verkäufers ab der *aktuellen* Seite des Dokuments. Erwartet
 * eine leere Seite (die Kopfzeile beginnt bei absoluten y=22) und hängt bei Bedarf weitere an.
 *
 * Getrennt von buildSettlementPdf, damit die Sammelabrechnung (alle Verkäufer in einer Datei)
 * dieselbe Layout-Logik benutzt statt einer zweiten Kopie – siehe
 * app/api/basars/[id]/settlements/abrechnungen.pdf/route.ts.
 */
export function drawSettlementPage(doc: jsPDF, data: SettlementPdfData): void {
  const { offered, sold, archive } = summarizeArticles(data.articles);

  // ── Kopf ────────────────────────────────────────────────
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.text('Abrechnung Kinderbasar', mL, 22);

  // Verkäufernummer oben rechts – das Merkmal, nach dem Abrechnungen sortiert und
  // ausgegeben werden, muss ohne Suchen erkennbar sein.
  doc.setFontSize(8);
  doc.setTextColor(130);
  doc.text('VERKÄUFERNUMMER', mR, 16, { align: 'right' });
  doc.setTextColor(0);
  doc.setFontSize(30);
  doc.text(`#${data.sellerNr}`, mR, 28, { align: 'right' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(12);
  doc.text(data.basarTitle, mL, 32);
  doc.text(`Verkäufer: ${data.sellerName}`, mL, 40);
  // Zusätzlich zur großen Nummer oben rechts auch hier, direkt beim Namen und in derselben
  // Größe: auf dem ausgedruckten Blatt liest man Name und Nummer so in einem Blick.
  doc.text(`Verkäufernummer: ${data.sellerNr}`, mL, 46);

  doc.setFontSize(9);
  doc.setTextColor(140);
  doc.text(`Erstellt: ${new Date(data.generatedAt).toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin' })}`, mL, 53);
  doc.setTextColor(0);

  doc.setDrawColor(210);
  doc.line(mL, 58, mR, 58);

  // ── Zusammenfassung ─────────────────────────────────────
  let y = 68;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(130);
  doc.text('ZUSAMMENFASSUNG', mL, y);
  doc.setTextColor(0);
  y += 7;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(11);
  const summaryRows: [string, string][] = [
    ['Verkaufserlös:', fmtPrice(data.grossRevenue)],
    [`Provision (${data.commissionPercent}%):`, `– ${fmt(data.commissionAmount)} €`],
    ['Teilnahmegebühr:', `– ${fmt(data.entryFeeAmount)} €`],
  ];
  for (const [label, value] of summaryRows) {
    doc.text(label, mL, y);
    doc.text(value, mR, y, { align: 'right' });
    y += 8;
  }
  doc.setDrawColor(180);
  doc.line(mL, y, mR, y);
  y += 7;

  // Der Auszahlbetrag ist auf 10 Cent gerundet (app/lib/payout.ts). Ohne das exakte
  // Ergebnis daneben ginge die Rechnung auf dem Blatt sichtbar nicht auf: 63,00 − 9,45
  // wären 53,55, ausgezahlt würden 53,60. Die Zeile erscheint deshalb genau dann, wenn
  // die Rundung etwas verändert hat – sonst wäre sie eine Wiederholung.
  const exactPayout = Math.max(0, data.grossRevenue - data.commissionAmount - data.entryFeeAmount);
  if (Math.abs(exactPayout - data.netPayout) >= 0.005) {
    doc.text('Ergebnis:', mL, y);
    doc.text(fmtPrice(exactPayout), mR, y, { align: 'right' });
    y += 8;
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.text('Auszahlung:', mL, y);
  doc.text(fmtPrice(data.netPayout), mR, y, { align: 'right' });
  y += 14;

  // ── Übersicht (Kernstück): angeboten = verkauft + Archiv ─
  doc.setDrawColor(210);
  doc.line(mL, y, mR, y);
  y += 9;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(130);
  doc.text('ÜBERSICHT', mL, y);
  doc.setTextColor(0);
  y += 7;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(11);
  const overviewRows: [string, string][] = [
    [`Angeboten: ${offered.count} Artikel`, fmtPrice(offered.sum)],
    [`Verkauft: ${sold.summary.count} Artikel`, fmtPrice(sold.summary.sum)],
    [`Zurück ins Archiv: ${archive.summary.count} Artikel`, fmtPrice(archive.summary.sum)],
  ];
  for (const [label, value] of overviewRows) {
    doc.text(label, mL, y);
    doc.text(value, mR, y, { align: 'right' });
    y += 8;
  }
  y += 1;
  doc.setFont('helvetica', 'italic');
  doc.setFontSize(8);
  doc.setTextColor(150);
  const hint = doc.splitTextToSize(
    'Nicht verkaufte Artikel bleiben im persönlichen Archiv und können beim nächsten Basar direkt wieder übernommen werden.',
    mR - mL
  ) as string[];
  hint.forEach((line, i) => doc.text(line, mL, y + i * 4));
  doc.setTextColor(0);
  y += hint.length * 4 + 8;

  // ── Tabelle: verkaufte Artikel ────────────────────────────
  doc.setDrawColor(210);
  doc.line(mL, y, mR, y);
  y += 9;

  const soldColumns: TableColumn[] = [
    { label: '#', x: mL + 2 },
    { label: 'Beschreibung', x: mL + 12 },
    { label: 'Größe', x: mL + 108 },
    { label: 'Uhrzeit', x: mL + 138 },
    { label: 'Preis', x: mR - 2, align: 'right' },
  ];
  drawArticleTable(
    doc,
    y,
    `VERKAUFTE ARTIKEL (${sold.summary.count})`,
    'Keine Artikel verkauft.',
    soldColumns,
    sold.articles,
    (a, i, ry) => {
      doc.text(String(i + 1), mL + 2, ry);
      doc.text(shortTitle(a.title), mL + 12, ry);
      doc.text(a.sizeLabel?.trim() || '–', mL + 108, ry);
      const t = a.soldAt
        ? new Date(a.soldAt).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' })
        : '–';
      doc.text(t, mL + 138, ry);
      doc.text(fmtPrice(a.price), mR - 2, ry, { align: 'right' });
    },
    sold.summary.sum
  );

  // Keine Einzelliste der unverkauften Artikel mehr (Wunsch vom 18.10.2026: „das ist zu viel").
  // Mit ihr brauchte im Herbstbasar 2026 die typische Abrechnung drei Seiten – 713 Seiten für
  // 214 Abrechnungen. Anzahl und Summe stehen weiter in der Übersicht oben, damit
  // „angeboten = verkauft + Archiv" auf dem Blatt aufgeht. Welche Artikel es sind, zeigt die
  // Basarseite des Verkäufers (Liste „Meine Artikel" mit Status, auch nach Basar-Ende).
}

/** Decimal-Spalte, wie Prisma sie liefert (Prisma.Decimal), oder schon eine Zahl. */
type DecimalColumn = number | { toNumber(): number };

/**
 * Daten einer Abrechnung aus den gespeicherten Zeilen. Einzel- und Sammelabrechnung bauen sie
 * beide hier, damit beide Blätter denselben Provisionssatz drucken: den persönlichen, falls
 * gesetzt, mit dem auch POST /settlements rechnet.
 */
export function buildSettlementPdfData(
  basar: { title: string; commissionPercent: DecimalColumn },
  basarSeller: {
    commissionOverride: DecimalColumn | null;
    seller: { firstName: string; lastName: string; sellerId: number };
    articles: {
      title: string;
      sizeLabel: string | null;
      price: DecimalColumn;
      status: SettlementPdfArticle['status'];
      soldAt: Date | null;
    }[];
  },
  settlement: {
    generatedAt: Date;
    grossRevenue: DecimalColumn;
    commissionAmount: DecimalColumn;
    entryFeeAmount: DecimalColumn;
    netPayout: DecimalColumn;
  },
): SettlementPdfData {
  return {
    basarTitle: basar.title,
    commissionPercent: Number(basarSeller.commissionOverride ?? basar.commissionPercent),
    sellerNr: basarSeller.seller.sellerId,
    sellerName: `${basarSeller.seller.firstName} ${basarSeller.seller.lastName}`,
    generatedAt: settlement.generatedAt.toISOString(),
    grossRevenue: Number(settlement.grossRevenue),
    commissionAmount: Number(settlement.commissionAmount),
    entryFeeAmount: Number(settlement.entryFeeAmount),
    netPayout: Number(settlement.netPayout),
    articles: basarSeller.articles.map(a => ({
      title: a.title,
      sizeLabel: a.sizeLabel,
      price: Number(a.price),
      status: a.status,
      soldAt: a.soldAt ? a.soldAt.toISOString() : null,
    })),
  };
}

export function buildSettlementPdf(data: SettlementPdfData): jsPDF {
  const doc = newSettlementDoc();
  drawSettlementPage(doc, data);
  return doc;
}

/** Dateinamen-tauglicher ASCII-Slug (Content-Disposition verträgt keine Umlaute). */
export function slug(s: string): string {
  return s
    .toLowerCase()
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'basar';
}

export function pdfResponse(bytes: ArrayBuffer, filename: string): Response {
  return new Response(new Uint8Array(bytes), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${filename}"`,
      // Artikel und Abrechnungen ändern sich jederzeit. Ein zwischengespeichertes PDF zeigte
      // veraltete Beträge oder Etiketten ohne Gegenstück in der Datenbank.
      'Cache-Control': 'no-store',
    },
  });
}
