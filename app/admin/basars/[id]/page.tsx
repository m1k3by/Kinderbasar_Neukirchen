'use client';

import { useState, useEffect, use, Fragment } from 'react';
import Header from '../../../components/Header';
import { fmt, fmtPercent } from '../../../lib/money';
import { getNavLinks, basarsAdminActiveKey, type NavUser } from '../../../lib/navLinks';
import BasarFormFields, { EMPTY_BASAR_FORM, basarFormFromApi, type BasarFormState } from '../BasarFormFields';
import { matchesParticipantFilter, matchesSheetSet, type ParticipantFilter, type SheetSet } from '../../../lib/participation';
import InvitesPanel from './InvitesPanel';
import { NEXT_STATUS, PREVIOUS_STATUS, STATUS_LABELS, transitionConfirmText, type BasarStatusValue } from '../../../lib/basarStatus';

interface Basar {
  id: string;
  title: string;
  description?: string;
  eventDate: string;
  location?: string;
  maxSellers: number;
  maxArticlesPerSeller: number;
  commissionPercent: number;
  entryFee: number;
  status: 'DRAFT' | 'OPEN' | 'ACTIVE' | 'CLOSED';
  /** Testbasar (app/lib/basarAccess.ts). Nicht optional: die Route liefert jedes Basar-Feld. */
  isTest: boolean;
  /**
   * **Optional, und das mit Absicht**: app/api/basars/[id]/route.ts haengt die Liste nur in
   * den Admin-Zweig (`...(isAdmin ? { basarSellers: … } : {})`). Diese Seite ist laut
   * middleware.ts aber auch fuer Kassierer erreichbar – bei denen ist das Feld `undefined`.
   * Stand es hier als Pflichtfeld, winkte TypeScript ein `basarSellers.length` durch und die
   * Seite stuerzte fuer jeden Kassierer beim Rendern ab (genau so passiert, 05.09.2026).
   * Ein Feld, das die API nur manchmal liefert, muss optional deklariert sein – erst dann
   * erzwingt der Compiler die Absicherung an jeder Zugriffsstelle.
   */
  basarSellers?: BasarSellerEntry[];
  /**
   * `_count.basarSellers` zaehlt nur die **aktiven** Teilnahmen (siehe das `where` in
   * app/api/basars/[id]/route.ts) – abgemeldete Zeilen bleiben wegen der Artikel-Historie
   * erhalten, duerfen aber nicht gegen `maxSellers` zaehlen. `basarSellers` enthaelt
   * dagegen **alle** Zeilen. Zwei verschiedene Mengen: fuer Kapazitaetsangaben `_count`,
   * fuer alles, was die Liste beschreibt, `basarSellers.length`.
   *
   * Nicht optional: die Route liefert `_count` immer. Waere es optional, machte ein
   * `?? 0` aus einer entfernten Projektion wortlos eine 0 – genau der Fall, der
   * /admin/tasks monatelang „0 / 8 Helfer" anzeigen liess (siehe CLAUDE.md).
   */
  _count: { basarSellers: number };
}

interface BasarSellerEntry {
  id: string;
  sellerId: number;
  /** Bereits aufgelöst: bei Orga true, auch wenn die Zeile selbst isActive=false trägt. */
  isActive: boolean;
  /** Roh aus der Zeile: hat sich aktiviert und belegt damit einen der maxSellers-Plätze. */
  activated: boolean;
  /** Woher das true kommt. Nicht optional – GET /api/basars/[id] liefert es im Adminzweig immer. */
  viaOrga: boolean;
  /**
   * `isEmployee` ist Pflichtfeld, nicht optional: GET /api/basars/[id] waehlt es im
   * Adminzweig immer mit aus, und `basarSellers` als Ganzes ist bereits optional (siehe
   * oben). Optional deklariert wuerde ein `?? false` aus einer entfernten Projektion
   * wortlos „Verkaeufer" machen – derselbe stumme Fehler wie „0 / 8 Helfer".
   */
  seller: { sellerId: number; firstName: string; lastName: string; email: string; isEmployee: boolean };
  _count: { articles: number };
}

const STATUS_COLORS: Record<string, string> = {
  DRAFT: 'bg-gray-100 text-gray-700', OPEN: 'bg-blue-100 text-blue-700',
  ACTIVE: 'bg-green-100 text-green-700', CLOSED: 'bg-red-100 text-red-700',
};
const NEXT_STATUS_LABEL: Record<string, string> = {
  DRAFT: '→ Öffnen', OPEN: '→ Aktivieren', ACTIVE: '→ Schließen',
};

interface CashierStat {
  cashierId: number | null;
  name: string;
  salesCount: number;
  revenue: number;
  firstScan: string | null;
  lastScan: string | null;
}
interface RateRow {
  label: string;
  offered: number;
  sold: number;
}
interface Stats {
  totals: {
    salesCount: number; revenue: number; cancelledCount: number;
    articlesOffered: number; articlesSold: number; activeSellers: number;
  };
  cashiers: CashierStat[];
  priceBands: RateRow[];
  sizes: RateRow[];
  categories: RateRow[];
}

interface TxItem {
  saleId: string;
  articleTitle: string;
  sizeLabel: string | null;
  qrCode: string;
  salePrice: number;
  isCancelled: boolean;
  sellerId: number;
  sellerName: string;
}
interface Transaction {
  txId: string | null;
  cashierId: number | null;
  cashierName: string;
  soldAt: string;
  total: number;
  items: TxItem[];
}

interface Cancellation {
  saleId: string;
  articleTitle: string;
  sizeLabel: string | null;
  qrCode: string;
  articleStatus: 'AVAILABLE' | 'SOLD' | 'RETURNED';
  salePrice: number;
  sellerId: number;
  sellerName: string;
  cashierId: number | null;
  cashierName: string | null;
  cancelledById: number | null;
  cancelledByName: string | null;
  soldAt: string;
  cancelledAt: string | null;
}

function dateTime(iso: string) {
  return new Date(iso).toLocaleString('de-DE', {
    day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
  });
}

function quote(offered: number, sold: number) {
  return offered > 0 ? Math.round((sold / offered) * 100) : 0;
}

function quoteColor(pct: number) {
  if (pct >= 60) return 'text-green-600 bg-green-500';
  if (pct >= 30) return 'text-yellow-600 bg-yellow-500';
  return 'text-red-600 bg-red-500';
}

function RateTable({ title, rows }: { title: string; rows: RateRow[] }) {
  return (
    <div className="bg-white rounded-xl shadow-sm overflow-hidden mt-4">
      <div className="px-4 py-3 border-b border-gray-200 font-semibold text-gray-700">{title}</div>
      {rows.length === 0 ? (
        <div className="text-center py-8 text-gray-400">Keine Artikel</div>
      ) : (
        <table className="w-full text-sm">
          <thead className="bg-gray-50 border-b border-gray-200">
            <tr>
              <th className="text-left px-4 py-3 font-semibold text-gray-600">Bezeichnung</th>
              <th className="text-right px-4 py-3 font-semibold text-gray-600">Angeboten</th>
              <th className="text-right px-4 py-3 font-semibold text-gray-600">Verkauft</th>
              <th className="text-right px-4 py-3 font-semibold text-gray-600">Quote</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {rows.map((r) => {
              const pct = quote(r.offered, r.sold);
              const [textColor, barColor] = quoteColor(pct).split(' ');
              return (
                <tr key={r.label} className="hover:bg-gray-50">
                  <td className="px-4 py-3 text-gray-800">
                    {r.label}
                    <div className="h-1.5 bg-gray-100 rounded-full mt-1.5 w-32">
                      <div className={`h-1.5 rounded-full ${barColor}`} style={{ width: `${pct}%` }} />
                    </div>
                  </td>
                  <td className="px-4 py-3 text-right text-gray-700">{r.offered}</td>
                  <td className="px-4 py-3 text-right text-gray-700">{r.sold}</td>
                  <td className={`px-4 py-3 text-right font-medium ${textColor}`}>{pct} %</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

function TransactionList({ transactions, onStorno, showCashier, startCollapsed }: {
  transactions: Transaction[]; onStorno: (saleId: string) => void; showCashier?: boolean;
  /** Vorgänge zugeklappt anzeigen. Ohne die Angabe stehen sie offen. */
  startCollapsed?: boolean;
}) {
  // Zweistufiges Storno: der erste Klick fragt nur nach und nennt Artikel und Betrag,
  // erst der zweite storniert. Ersetzt den generischen confirm()-Dialog, der nicht sagte,
  // welche Position getroffen wird.
  const [pendingSaleId, setPendingSaleId] = useState<string | null>(null);

  // Merkt sich nur die Vorgänge, die vom Startzustand abweichen – so bleibt die Zuordnung
  // richtig, wenn nachgeladene Vorgänge dazukommen (die Kassiererliste lädt asynchron).
  const [toggled, setToggled] = useState<Set<string>>(new Set());
  const isOpen = (key: string) => (startCollapsed ? toggled.has(key) : !toggled.has(key));

  function toggleTx(key: string) {
    // Eine offene Storno-Rückfrage soll nicht in einem zugeklappten Vorgang weiterleben und
    // beim nächsten Aufklappen wieder auftauchen.
    setPendingSaleId(null);
    setToggled(prev => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }

  if (transactions.length === 0) {
    return <div className="text-center py-4 text-gray-400">Keine Kassenvorgänge</div>;
  }
  return (
    <div className="space-y-3">
      {transactions.map(t => {
        const txKey = t.txId ?? t.items[0]?.saleId;
        const open = isOpen(txKey);
        return (
        <div key={txKey} className="bg-white rounded-lg border border-gray-200 overflow-hidden">
          <button
            type="button"
            onClick={() => toggleTx(txKey)}
            aria-expanded={open}
            className={`w-full flex items-center justify-between gap-2 px-3 py-2 bg-gray-50 text-sm text-left hover:bg-gray-100 transition-colors ${open ? 'border-b border-gray-200' : ''}`}
          >
            <span className="flex items-center gap-1.5 text-gray-600">
              <span className={`inline-block text-gray-400 transition-transform ${open ? 'rotate-90' : ''}`}>▶</span>
              <span>
                {new Date(t.soldAt).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}
                {' · '}{t.items.length} {t.items.length === 1 ? 'Position' : 'Positionen'}
                {showCashier && (
                  <span className="text-gray-400"> · {t.cashierName}{t.cashierId !== null && ` #${t.cashierId}`}</span>
                )}
              </span>
            </span>
            <span className="font-semibold text-gray-800">{fmt(t.total)}</span>
          </button>
          {open && (
          <table className="w-full text-sm">
            <tbody className="divide-y divide-gray-100">
              {t.items.map(i => (
                <tr key={i.saleId} className={pendingSaleId === i.saleId ? 'bg-red-50' : ''}>
                  <td className={`px-3 py-2 text-gray-800 ${i.isCancelled ? 'line-through text-gray-400' : ''}`}>
                    {i.articleTitle}{i.sizeLabel && <span className="text-gray-400"> ({i.sizeLabel})</span>}
                  </td>
                  <td className={`px-3 py-2 text-gray-500 ${i.isCancelled ? 'line-through text-gray-400' : ''}`}>
                    {i.sellerName} <span className="text-gray-400">#{i.sellerId}</span>
                  </td>
                  <td className={`px-3 py-2 text-right text-gray-700 ${i.isCancelled ? 'line-through text-gray-400' : ''}`}>
                    {fmt(i.salePrice)}
                  </td>
                  <td className="px-3 py-2 text-right whitespace-nowrap">
                    {i.isCancelled ? (
                      <span className="text-xs text-gray-400 font-medium">storniert</span>
                    ) : pendingSaleId === i.saleId ? (
                      <span className="inline-flex items-center gap-2 text-xs">
                        <span className="text-red-800">
                          „{i.articleTitle}“ für {fmt(i.salePrice)} stornieren?
                        </span>
                        <button type="button"
                          onClick={() => { setPendingSaleId(null); onStorno(i.saleId); }}
                          className="px-2 py-1 rounded bg-red-600 text-white font-semibold hover:bg-red-700">
                          Ja, stornieren
                        </button>
                        <button type="button" onClick={() => setPendingSaleId(null)}
                          className="px-2 py-1 rounded border border-gray-300 text-gray-600 hover:bg-gray-50">
                          Abbrechen
                        </button>
                      </span>
                    ) : (
                      <button type="button" onClick={() => setPendingSaleId(i.saleId)}
                        className="text-xs text-red-600 hover:underline font-medium">
                        Stornieren
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          )}
        </div>
        );
      })}
    </div>
  );
}

function CancellationTable({ rows }: { rows: Cancellation[] }) {
  if (rows.length === 0) {
    return <div className="text-center py-8 text-gray-400">Keine Stornos in diesem Basar</div>;
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="bg-gray-50 border-b border-gray-200">
          <tr>
            <th className="text-left px-4 py-3 font-semibold text-gray-600">Artikel</th>
            <th className="text-left px-4 py-3 font-semibold text-gray-600">Angeboten von</th>
            <th className="text-left px-4 py-3 font-semibold text-gray-600">Gescannt von</th>
            <th className="text-left px-4 py-3 font-semibold text-gray-600">Storniert von</th>
            <th className="text-right px-4 py-3 font-semibold text-gray-600">Betrag</th>
            <th className="text-left px-4 py-3 font-semibold text-gray-600">Danach</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100">
          {rows.map(c => (
            <tr key={c.saleId} className="hover:bg-gray-50 align-top">
              <td className="px-4 py-3 text-gray-800">
                {c.articleTitle}{c.sizeLabel && <span className="text-gray-400"> ({c.sizeLabel})</span>}
                <div className="text-xs text-gray-400">{c.qrCode} · verkauft {dateTime(c.soldAt)}</div>
              </td>
              <td className="px-4 py-3 text-gray-700">
                {c.sellerName} <span className="text-gray-400">#{c.sellerId}</span>
              </td>
              <td className="px-4 py-3 text-gray-700">
                {c.cashierName ? <>{c.cashierName} <span className="text-gray-400">#{c.cashierId}</span></> : <span className="text-gray-400">Ohne Zuordnung</span>}
              </td>
              <td className="px-4 py-3 text-gray-700">
                {c.cancelledByName ?? <span className="text-gray-400">unbekannt (vor Protokollierung)</span>}
                {c.cancelledById !== null && <span className="text-gray-400"> #{c.cancelledById}</span>}
                {c.cancelledAt && <div className="text-xs text-gray-400">{dateTime(c.cancelledAt)}</div>}
              </td>
              <td className="px-4 py-3 text-right text-gray-700">{fmt(c.salePrice)}</td>
              <td className="px-4 py-3">
                {c.articleStatus === 'SOLD' ? (
                  <span className="text-xs text-green-700">erneut verkauft</span>
                ) : (
                  <span className="text-xs text-gray-500">nicht wieder verkauft</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function formatDuration(fromIso: string, toIso: string) {
  const ms = new Date(toIso).getTime() - new Date(fromIso).getTime();
  const totalMinutes = Math.max(0, Math.round(ms / 60000));
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return h > 0 ? `${h} h ${m} min` : `${m} min`;
}

export default function AdminBasarDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [basar, setBasar] = useState<Basar | null>(null);
  const [loading, setLoading] = useState(true);
  // Fehlgeschlagene Abfragen zeigen einen Fehler, nicht den Leerzustand ("nicht gefunden", "keine …").
  const [basarLoadFailed, setBasarLoadFailed] = useState(false);
  const [statsLoadFailed, setStatsLoadFailed] = useState(false);
  const [message, setMessage] = useState<{ text: string; kind: 'success' | 'error' } | null>(null);
  const [search, setSearch] = useState('');
  const [participantFilter, setParticipantFilter] = useState<ParticipantFilter>('all');
  const [hideOrga, setHideOrga] = useState(false);
  const [tab, setTab] = useState<'overview' | 'sellers' | 'stats'>('overview');
  const [stats, setStats] = useState<Stats | null>(null);
  const [statsLoading, setStatsLoading] = useState(false);
  const [expandedCashier, setExpandedCashier] = useState<string | null>(null);
  const [cashierTx, setCashierTx] = useState<Record<string, Transaction[]>>({});
  const [cashierTxLoading, setCashierTxLoading] = useState<Record<string, boolean>>({});
  const [cashierTxLoadFailed, setCashierTxLoadFailed] = useState<Record<string, boolean>>({});
  // Die Route liefert Vorgänge seitenweise: nextCursor null = keine weitere Seite,
  // totalCount = Zahl aller Vorgänge des Kassierers (summary.bons).
  const [cashierTxPaging, setCashierTxPaging] = useState<Record<string, { nextCursor: string | null; totalCount: number }>>({});
  // Zwei getrennte Suchfelder – nur so lässt sich nach Kassierer UND Artikel zugleich
  // filtern (siehe app/api/basars/[id]/transactions/route.ts).
  const [txArticleSearch, setTxArticleSearch] = useState('');
  const [txCashierSearch, setTxCashierSearch] = useState('');
  const [txSearchResults, setTxSearchResults] = useState<Transaction[] | null>(null);
  const [txSearchLoading, setTxSearchLoading] = useState(false);
  const [txSearchFailed, setTxSearchFailed] = useState(false);
  const [txSearchHasMore, setTxSearchHasMore] = useState(false);
  const [txError, setTxError] = useState('');
  const [cancellations, setCancellations] = useState<Cancellation[] | null>(null);
  const [cancellationsOpen, setCancellationsOpen] = useState(false);
  const [cancellationsLoading, setCancellationsLoading] = useState(false);
  const [editMode, setEditMode] = useState(false);
  const [form, setForm] = useState<BasarFormState>(EMPTY_BASAR_FORM);
  const [saving, setSaving] = useState(false);
  // Default to admin nav until /api/me resolves – see app/admin/basars/page.tsx for why
  // this matters (cashiers can also reach /admin/basars/**).
  const [navUser, setNavUser] = useState<NavUser | null>(null);

  useEffect(() => { loadBasar(); loadMe(); }, [id]);

  async function loadMe() {
    try {
      const res = await fetch('/api/me');
      if (!res.ok) return;
      const me = await res.json();
      if (me.role === 'admin') {
        setNavUser({ role: 'admin' });
      } else {
        setNavUser({ role: me.isEmployee ? 'employee' : 'seller', isEmployee: me.isEmployee, isCashier: me.isCashier });
      }
    } catch { /* ignore – keep admin default */ }
  }

  async function loadBasar() {
    setLoading(true);
    setBasarLoadFailed(false);
    try {
      const res = await fetch(`/api/basars/${id}`);
      if (res.ok) {
        const data = await res.json();
        setBasar(data);
        setForm(basarFormFromApi(data));
      } else if (res.status !== 404) {
        setBasarLoadFailed(true);
      }
    } catch {
      setBasarLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }

  async function loadStats() {
    const res = await fetch(`/api/basars/${id}/stats`);
    if (!res.ok) throw new Error(`GET /api/basars/${id}/stats: ${res.status}`);
    setStats(await res.json());
  }

  function handleTabChange(t: 'overview' | 'sellers' | 'stats') {
    setTab(t);
    if (t === 'stats' && !stats && !statsLoading) {
      setStatsLoading(true);
      setStatsLoadFailed(false);
      loadStats()
        .catch(() => setStatsLoadFailed(true))
        .finally(() => setStatsLoading(false));
    }
  }

  // Suche über alle Kassiervorgänge – debounced, damit nicht pro Tastendruck eine Anfrage
  // rausgeht. Leeres Suchfeld → null, dann zeigt die stats-Tab wieder die normale
  // Kassiereransicht statt der flachen Trefferliste.
  useEffect(() => {
    const article = txArticleSearch.trim();
    const cashier = txCashierSearch.trim();
    // Beide Felder leer → keine Suche, die stats-Tab zeigt wieder die Kassiereransicht.
    // Ein einzelnes gefülltes Feld sucht nur in dieser Dimension, beide zugleich verknüpft
    // sie mit UND.
    if (!article && !cashier) { setTxSearchResults(null); return; }
    setTxSearchLoading(true);
    const timer = setTimeout(() => {
      const params = new URLSearchParams();
      if (article) params.set('article', article);
      if (cashier) params.set('cashier', cashier);
      setTxSearchFailed(false);
      fetch(`/api/basars/${id}/transactions?${params.toString()}`)
        .then(res => res.ok ? res.json() : Promise.reject(new Error(`transactions: ${res.status}`)))
        .then(data => { setTxSearchResults(data.transactions); setTxSearchHasMore(data.nextCursor !== null); })
        .catch(() => setTxSearchFailed(true))
        .finally(() => setTxSearchLoading(false));
    }, 300);
    return () => clearTimeout(timer);
  }, [txArticleSearch, txCashierSearch, id]);

  /** Lädt die erste (cursor null) oder die nächste Seite der Vorgänge eines Kassierers. */
  function loadCashierTx(key: string, cursor: string | null) {
    setCashierTxLoading(prev => ({ ...prev, [key]: true }));
    setCashierTxLoadFailed(prev => ({ ...prev, [key]: false }));
    const cursorParam = cursor ? `&cursor=${encodeURIComponent(cursor)}` : '';
    fetch(`/api/basars/${id}/transactions?cashierId=${key}${cursorParam}`)
      .then(res => res.ok ? res.json() : Promise.reject(new Error(`transactions: ${res.status}`)))
      .then(data => {
        setCashierTx(prev => ({ ...prev, [key]: [...(cursor ? prev[key] : []), ...data.transactions] }));
        setCashierTxPaging(prev => ({ ...prev, [key]: { nextCursor: data.nextCursor, totalCount: data.summary.bons } }));
      })
      .catch(() => setCashierTxLoadFailed(prev => ({ ...prev, [key]: true })))
      .finally(() => setCashierTxLoading(prev => ({ ...prev, [key]: false })));
  }

  function toggleCashier(c: CashierStat) {
    const key = c.cashierId === null ? 'null' : String(c.cashierId);
    if (expandedCashier === key) { setExpandedCashier(null); return; }
    setExpandedCashier(key);
    if (!cashierTx[key]) loadCashierTx(key, null);
  }

  function loadCancellations() {
    setCancellationsLoading(true);
    fetch(`/api/basars/${id}/cancellations`)
      .then(res => res.ok ? res.json() : null)
      .then(data => { if (data) setCancellations(data.cancellations); })
      .finally(() => setCancellationsLoading(false));
  }

  function toggleCancellations() {
    const next = !cancellationsOpen;
    setCancellationsOpen(next);
    if (next && !cancellations && !cancellationsLoading) loadCancellations();
  }

  function patchTransactions(list: Transaction[], saleId: string, isCancelled: boolean): Transaction[] {
    return list.map(t => {
      if (!t.items.some(i => i.saleId === saleId)) return t;
      const items = t.items.map(i => i.saleId === saleId ? { ...i, isCancelled } : i);
      const total = items.filter(i => !i.isCancelled).reduce((sum, i) => sum + i.salePrice, 0);
      return { ...t, items, total };
    });
  }

  // Setzt nur diese eine Position, auch beim Zurückrollen: ein Schnappschuss von vorher machte
  // ein parallel laufendes zweites Storno in der Anzeige rückgängig.
  function markCancelled(saleId: string, isCancelled: boolean) {
    setCashierTx(prev => {
      const next: Record<string, Transaction[]> = {};
      for (const [key, list] of Object.entries(prev)) next[key] = patchTransactions(list, saleId, isCancelled);
      return next;
    });
    setTxSearchResults(prev => prev ? patchTransactions(prev, saleId, isCancelled) : prev);
  }

  // Bestätigung passiert zweistufig in TransactionList – hier kein confirm() mehr.
  async function handleStorno(saleId: string) {
    markCancelled(saleId, true);

    try {
      const res = await fetch(`/api/sales/${saleId}`, { method: 'DELETE' });
      if (res.ok) {
        // Storno-Liste ist jetzt veraltet: offen → nachladen, sonst beim nächsten Öffnen.
        if (cancellationsOpen) loadCancellations();
        else setCancellations(null);
        // Kennzahlen (Verkäufe, Umsatz, Stornos, je Kassierer) ebenso, ohne den Tab neu aufzubauen.
        loadStats().catch(() => {
          setTxError('Storno gebucht, die Kennzahlen konnten nicht neu geladen werden – Seite neu laden');
          setTimeout(() => setTxError(''), 6000);
        });
      }
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        markCancelled(saleId, false);
        setTxError(data.error || 'Storno fehlgeschlagen');
        setTimeout(() => setTxError(''), 6000);
      }
    } catch {
      markCancelled(saleId, false);
      setTxError('Storno fehlgeschlagen – Netzwerkfehler');
      setTimeout(() => setTxError(''), 6000);
    }
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await fetch(`/api/basars/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      });
      if (res.ok) {
        setMessage({ text: 'Gespeichert', kind: 'success' });
        setEditMode(false);
        loadBasar();
      } else {
        const data = await res.json();
        setMessage({ text: data.error || 'Fehler', kind: 'error' });
      }
    } finally {
      setSaving(false);
      setTimeout(() => setMessage(null), 3000);
    }
  }

  // Vorwärts und zurück über denselben Weg: Zielstatus explizit mitschicken, damit der Server
  // genau den Schritt ausführt, den die Rückfrage beschrieben hat – auch wenn ein zweiter
  // Admin den Status inzwischen geändert hat (dann lehnt der Server den Sprung mit 400 ab).
  async function changeStatus(target: BasarStatusValue | null) {
    if (!basar || !target) return;
    if (!confirm(transitionConfirmText(basar.status, target))) return;
    const res = await fetch(`/api/basars/${id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: target }),
    });
    if (res.ok) loadBasar();
    else { const data = await res.json(); setMessage({ text: data.error || 'Fehler', kind: 'error' }); setTimeout(() => setMessage(null), 4000); }
  }

  const tabLabels: Record<'overview' | 'sellers' | 'stats', string> = {
    overview: 'Übersicht',
    // Die Zahl muss die Liste im Reiter beschreiben, und die zeigt aktive *und* abgemeldete
    // Teilnehmer. `_count.basarSellers` zaehlt nur die aktiven – damit stand hier eine
    // kleinere Zahl, als direkt darunter Zeilen zu sehen waren.
    sellers: `Verkäufer (${basar?.basarSellers?.length ?? 0})`,
    stats: 'Statistik',
  };

  const allSellers = basar?.basarSellers ?? [];

  // Die Zahlen an den Filterknöpfen beziehen sich auf die ganze Liste, nicht auf das
  // Suchergebnis – sonst änderte sich „Aktiv angemeldet (181)" beim Tippen und stimmte
  // nicht mehr mit der Kachel in der Übersicht überein. „Orga ausblenden" fließt dagegen
  // mit ein: das ist eine bewusste Einschränkung der Menge, keine Suche. Solange es an ist,
  // kann „Aktiv angemeldet" deshalb kleiner sein als die Kachel (aktivierte Orga fällt raus).
  const participantFilters: { key: ParticipantFilter; label: string }[] = [
    { key: 'all', label: 'Alle' },
    { key: 'activated', label: 'Aktiv angemeldet' },
    { key: 'activatedNoArticles', label: 'Aktiv, ohne Artikel' },
  ];
  const filterCount = (f: ParticipantFilter) => allSellers.filter(bs => matchesParticipantFilter(bs, f, hideOrga)).length;

  // Anlieferzettel: gezählt *ohne* „Orga ausblenden" und mit matchesSheetSet (Orga immer
  // dabei). Die Zahl am Knopf muss der Seitenzahl im PDF entsprechen; die Route nutzt dieselbe
  // Funktion und dieselben Orga-Platzhalter, kennt das Häkchen aber nicht.
  const sheetSets: { key: SheetSet; label: string }[] = [
    { key: 'activated', label: 'Aktiv angemeldet + Orga' },
    { key: 'withArticles', label: 'Mit Artikeln + Orga' },
  ];
  const sheetCount = (s: SheetSet) => allSellers.filter(bs => matchesSheetSet(bs, s)).length;

  const filteredSellers = allSellers.filter(bs =>
    matchesParticipantFilter(bs, participantFilter, hideOrga) && (
      search === '' ||
      bs.seller.firstName.toLowerCase().includes(search.toLowerCase()) ||
      bs.seller.lastName.toLowerCase().includes(search.toLowerCase()) ||
      bs.seller.email.toLowerCase().includes(search.toLowerCase()) ||
      String(bs.seller.sellerId).includes(search)
    )
  );

  if (loading) return (
    <div className="min-h-screen bg-gray-50">
      <Header links={getNavLinks(navUser, basarsAdminActiveKey(navUser))} />
      <div className="text-center py-20 text-gray-500">Laden…</div>
    </div>
  );

  if (!basar) return (
    <div className="min-h-screen bg-gray-50">
      <Header links={getNavLinks(navUser, basarsAdminActiveKey(navUser))} />
      <div className="text-center py-20 text-red-500">
        {basarLoadFailed ? 'Basar konnte nicht geladen werden – bitte Seite neu laden' : 'Basar nicht gefunden'}
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-gray-50">
      <Header links={getNavLinks(navUser, basarsAdminActiveKey(navUser))} />
      <div className="max-w-5xl mx-auto p-6">
        {message && (
          <div className={`mb-4 px-4 py-3 rounded-lg font-medium ${message.kind === 'error' ? 'bg-red-100 text-red-800' : 'bg-green-100 text-green-800'}`}>
            {message.text}
          </div>
        )}

        {/* Header */}
        {/* flex-wrap an beiden Ebenen: mit „← zurück zu …" sind es bis zu drei Knöpfe, gemessen
            412 px breit – mehr als ein Handy (375 px). Ohne Umbruch liefen sie seitlich hinaus. */}
        <div className="flex flex-wrap items-start justify-between gap-4 mb-6">
          <div>
            <div className="flex items-center gap-3 mb-1">
              <span className={`px-2 py-0.5 rounded-full text-xs font-semibold ${STATUS_COLORS[basar.status]}`}>
                {STATUS_LABELS[basar.status]}
              </span>
              {basar.isTest && (
                <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-purple-100 text-purple-800">TEST</span>
              )}
              <h1 className="text-2xl font-bold text-gray-800">{basar.title}</h1>
            </div>
            <p className="text-gray-500">
              {new Date(basar.eventDate).toLocaleDateString('de-DE', { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' })}
              {basar.location && ` · ${basar.location}`}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {navUser?.role === 'admin' && !editMode && basar.status !== 'CLOSED' && (
              <button onClick={() => setEditMode(true)}
                className="px-3 py-1.5 bg-gray-100 hover:bg-gray-200 text-gray-700 text-sm rounded-lg transition-colors">
                Bearbeiten
              </button>
            )}
            {navUser?.role === 'admin' && PREVIOUS_STATUS[basar.status] && (
              <button onClick={() => changeStatus(PREVIOUS_STATUS[basar.status])}
                className="px-3 py-1.5 bg-white border border-gray-300 hover:bg-gray-50 text-gray-700 text-sm rounded-lg transition-colors">
                ← zurück zu {STATUS_LABELS[PREVIOUS_STATUS[basar.status]!]}
              </button>
            )}
            {navUser?.role === 'admin' && NEXT_STATUS_LABEL[basar.status] && (
              <button onClick={() => changeStatus(NEXT_STATUS[basar.status])}
                className="px-3 py-1.5 bg-yellow-500 hover:bg-yellow-600 text-gray-900 text-sm font-medium rounded-lg transition-colors">
                {NEXT_STATUS_LABEL[basar.status]}
              </button>
            )}
          </div>
        </div>

        {/* Edit form */}
        {editMode && navUser?.role === 'admin' && (
          <div className="bg-white rounded-xl shadow-md p-6 mb-6">
            <form onSubmit={handleSave} className="grid md:grid-cols-2 gap-4">
              <BasarFormFields form={form} setForm={setForm} economicsLocked={basar.status === 'ACTIVE'} />
              <div className="md:col-span-2 flex gap-3 justify-end">
                <button type="button" onClick={() => setEditMode(false)} className="px-4 py-2 text-gray-600 hover:bg-gray-100 rounded-lg transition-colors">Abbrechen</button>
                <button type="submit" disabled={saving} className="px-6 py-2 bg-yellow-500 hover:bg-yellow-600 text-gray-900 font-semibold rounded-lg transition-colors disabled:opacity-50">
                  {saving ? 'Speichern…' : 'Speichern'}
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Tabs – "Verkäufer" nur für Admins: GET /api/basars/[id] liefert die Verkäuferliste
            (Namen, E-Mails) nur an role==='admin', für alle anderen wäre der Tab immer leer. */}
        <div className="flex gap-1 mb-4 bg-gray-100 rounded-xl p-1 w-fit">
          {(navUser?.role === 'admin' ? (['overview', 'sellers', 'stats'] as const) : (['overview'] as const)).map(t => (
            <button key={t} onClick={() => handleTabChange(t)}
              className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${tab === t ? 'bg-white shadow text-gray-900' : 'text-gray-500 hover:text-gray-700'}`}>
              {tabLabels[t]}
            </button>
          ))}
        </div>

        {tab === 'overview' && (
          <div className="grid md:grid-cols-3 gap-4">
            {[
              // Hier ist die aktive Zahl richtig: gegen `maxSellers` zaehlen nur aktive Teilnahmen.
              // Dieselbe Menge zeigt im Reiter „Verkäufer" der Filter „Aktiv angemeldet" – gleiches
              // Wort an beiden Stellen, damit erkennbar ist, dass es dieselben Personen sind.
              { label: 'Verkäufer aktiv angemeldet', value: basar._count.basarSellers, sub: `von max. ${basar.maxSellers}` },
              { label: 'Provision', value: fmtPercent(Number(basar.commissionPercent)), sub: '' },
              { label: 'Gebühr', value: fmt(Number(basar.entryFee)), sub: 'Teilnahme' },
            ].map(card => (
              <div key={card.label} className="bg-white rounded-xl shadow-sm p-5 text-center">
                <div className="text-3xl font-bold text-gray-800">{card.value}</div>
                <div className="text-sm text-gray-500 mt-1">{card.label} {card.sub && <span className="text-gray-400">{card.sub}</span>}</div>
              </div>
            ))}
          </div>
        )}
        {tab === 'overview' && basar.isTest && navUser?.role === 'admin' && (
          <InvitesPanel basarId={basar.id} />
        )}

        {tab === 'sellers' && navUser?.role === 'admin' && (
          <div>
            <div className="bg-white rounded-xl shadow-sm p-4 mb-4">
              <div className="text-sm font-semibold text-gray-800 mb-2">Anlieferzettel drucken</div>
              <div className="flex flex-wrap gap-2">
                {sheetSets.map(s => {
                  const n = sheetCount(s.key);
                  // target="_blank": als PWA ohne Zurück-Knopf würde das PDF sonst das App-Fenster
                  // ersetzen (CLAUDE.md, PDF-Regel 7).
                  return n > 0 ? (
                    <a
                      key={s.key}
                      href={`/api/basars/${basar.id}/anlieferzettel.pdf?set=${s.key}`}
                      target="_blank"
                      rel="noopener"
                      className="px-3 py-1.5 rounded-lg text-sm font-medium bg-yellow-500 hover:bg-yellow-600 text-gray-900 transition-colors"
                    >
                      {s.label} ({n})
                    </a>
                  ) : (
                    <span key={s.key} className="px-3 py-1.5 rounded-lg text-sm font-medium bg-gray-100 text-gray-400">
                      {s.label} (0)
                    </span>
                  );
                })}
              </div>
              <p className="text-xs text-gray-500 mt-2">
                Ein A4-Blatt quer pro Person, nach Nummer sortiert. Orga bekommt in beiden Varianten
                immer einen Zettel, auch ohne Anmeldung und ohne Artikel. „Mit Artikeln“ heißt sonst:
                angemeldet, mit mindestens einem Artikel. Beim Drucken ‚Tatsächliche Größe‘ / 100 % wählen.
              </p>
            </div>
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Suche nach Name, E-Mail oder Nummer…"
              className="w-full border border-gray-300 rounded-lg px-3 py-2 mb-3 focus:outline-none focus:ring-2 focus:ring-yellow-500" />
            <div className="flex flex-wrap gap-2 mb-2">
              {participantFilters.map(f => (
                <button
                  key={f.key}
                  type="button"
                  aria-pressed={participantFilter === f.key}
                  onClick={() => setParticipantFilter(f.key)}
                  className={`px-3 py-1.5 rounded-full text-sm font-medium border transition-colors ${participantFilter === f.key ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-700 border-gray-300 hover:border-gray-400'}`}
                >
                  {f.label} ({filterCount(f.key)})
                </button>
              ))}
              <label className="flex items-center gap-2 px-3 py-1.5 text-sm text-gray-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={hideOrga}
                  onChange={e => setHideOrga(e.target.checked)}
                  className="h-4 w-4 accent-gray-900"
                />
                Orga ausblenden
              </label>
            </div>
            {/* Belegt in app/api/basars/[id]/articles/route.ts: Artikel anlegen ist bewusst von der
                Teilnahme entkoppelt und legt dabei eine inaktive Zeile an. */}
            <p className="text-xs text-gray-500 mb-4">
              „Alle“ umfasst aktiv Angemeldete, wieder Abgemeldete, alle, die hier Artikel
              vorbereitet haben, ohne sich anzumelden, und alle Orga-Personen – auch ohne
              Anmeldung und ohne Artikel. Nur „Aktiv angemeldet“ belegt einen der {basar.maxSellers} Plätze.
            </p>
            {filteredSellers.length === 0 ? (
              <div className="text-center py-8 text-gray-400">Keine Verkäufer gefunden</div>
            ) : (
              <div className="bg-white rounded-xl shadow-sm overflow-hidden">
                <table className="w-full text-sm">
                  <thead className="bg-gray-50 border-b border-gray-200">
                    <tr>
                      <th className="text-left px-4 py-3 font-semibold text-gray-600">Nr.</th>
                      <th className="text-left px-4 py-3 font-semibold text-gray-600">Name</th>
                      <th className="text-left px-4 py-3 font-semibold text-gray-600">Rolle</th>
                      <th className="text-left px-4 py-3 font-semibold text-gray-600 hidden md:table-cell">E-Mail</th>
                      <th className="text-right px-4 py-3 font-semibold text-gray-600">Artikel</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {filteredSellers.map(bs => (
                      <tr key={bs.id} className="hover:bg-gray-50">
                        <td className="px-4 py-3 font-bold text-gray-700">#{bs.seller.sellerId}</td>
                        <td className="px-4 py-3 text-gray-800">{bs.seller.firstName} {bs.seller.lastName}
                          <span className={`ml-2 text-xs px-1.5 py-0.5 rounded ${bs.isActive ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-500'}`}>
                            {bs.viaOrga ? 'aktiv (Orga)' : bs.isActive ? 'aktiv' : 'inaktiv'}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          <span
                            title={bs.seller.isEmployee ? 'Mitarbeiter' : 'Verkäufer'}
                            className={`text-xs font-medium px-1.5 py-0.5 rounded ${bs.seller.isEmployee ? 'bg-indigo-100 text-indigo-700' : 'bg-gray-100 text-gray-600'}`}
                          >
                            {bs.seller.isEmployee ? 'MA' : 'VK'}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-gray-500 hidden md:table-cell">{bs.seller.email}</td>
                        <td className="px-4 py-3 text-right text-gray-700 font-medium">{bs._count.articles}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {tab === 'stats' && navUser?.role === 'admin' && (
          <div>
            {statsLoading ? (
              <div className="text-center py-8 text-gray-400">Laden…</div>
            ) : statsLoadFailed ? (
              <div className="text-center py-8 text-red-500">Statistik konnte nicht geladen werden – Reiter erneut öffnen oder Seite neu laden</div>
            ) : !stats || (stats.totals.salesCount === 0 && stats.totals.articlesOffered === 0) ? (
              // Nur ausblenden, wenn es wirklich nichts zu zeigen gibt. Preis- und
              // Größenverteilung beziehen sich auf ANGEBOTENE Artikel und sind gerade
              // vor dem ersten Verkauf am nützlichsten – etwa um zu sehen, welche
              // Größen im laufenden Anmeldezeitraum noch fehlen.
              <div className="text-center py-8 text-gray-400">Noch keine Artikel und keine Verkäufe</div>
            ) : (
              <>
                <div className="grid md:grid-cols-3 gap-4 mb-4">
                  {[
                    { label: 'Verkäufe', value: stats.totals.salesCount, sub: '' },
                    { label: 'Umsatz', value: fmt(stats.totals.revenue), sub: '' },
                    { label: 'Stornos', value: stats.totals.cancelledCount, sub: '' },
                    {
                      label: 'Artikel angeboten', value: stats.totals.articlesOffered,
                      sub: `davon ${stats.totals.articlesSold} verkauft (${stats.totals.articlesOffered > 0 ? Math.round((stats.totals.articlesSold / stats.totals.articlesOffered) * 100) : 0} %)`,
                    },
                    { label: 'Aktive Verkäufer', value: stats.totals.activeSellers, sub: '' },
                  ].map(card => (
                    <div key={card.label} className="bg-white rounded-xl shadow-sm p-5 text-center">
                      <div className="text-3xl font-bold text-gray-800">{card.value}</div>
                      <div className="text-sm text-gray-500 mt-1">{card.label}</div>
                      {card.sub && <div className="text-xs text-gray-400 mt-1">{card.sub}</div>}
                    </div>
                  ))}
                </div>

                {/* Getrennte Felder: gefüllt werden kann eines oder beide, beide zugleich
                    bedeutet „dieser Artikel bei diesem Kassierer“. */}
                <div className="flex flex-col sm:flex-row gap-2 mb-4">
                  <label className="flex-1">
                    <span className="sr-only">Artikel durchsuchen</span>
                    <input value={txArticleSearch} onChange={e => setTxArticleSearch(e.target.value)}
                      placeholder="Artikel, QR-Code oder Verkäufer – z. B. „jeans blau 128“"
                      className="w-full border border-gray-300 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-yellow-500" />
                  </label>
                  <label className="sm:w-72">
                    <span className="sr-only">Kassierer durchsuchen</span>
                    <input value={txCashierSearch} onChange={e => setTxCashierSearch(e.target.value)}
                      placeholder="Kassierer (Name oder Nummer)"
                      className="w-full border border-gray-300 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-yellow-500" />
                  </label>
                </div>

                {txError && (
                  <div className="mb-4 px-4 py-3 rounded-lg font-medium bg-red-100 text-red-800">{txError}</div>
                )}

                {(txArticleSearch.trim() || txCashierSearch.trim()) ? (
                  <div className="bg-white rounded-xl shadow-sm p-4">
                    {txSearchLoading ? (
                      <div className="text-center py-8 text-gray-400">Suche…</div>
                    ) : txSearchFailed ? (
                      <div className="text-center py-8 text-red-500">Suche fehlgeschlagen – bitte erneut versuchen</div>
                    ) : (
                      <>
                        <TransactionList transactions={txSearchResults ?? []} onStorno={handleStorno} showCashier />
                        {txSearchHasMore && (
                          <p className="text-center text-xs text-gray-500 mt-3">
                            Es gibt weitere Treffer – nur die ersten {txSearchResults?.length} Vorgänge sind gezeigt. Suche eingrenzen.
                          </p>
                        )}
                      </>
                    )}
                  </div>
                ) : (
                  <div className="bg-white rounded-xl shadow-sm overflow-hidden">
                    <table className="w-full text-sm">
                      <thead className="bg-gray-50 border-b border-gray-200">
                        <tr>
                          <th className="text-left px-4 py-3 font-semibold text-gray-600">Kassierer</th>
                          <th className="text-right px-4 py-3 font-semibold text-gray-600">Scans</th>
                          <th className="text-right px-4 py-3 font-semibold text-gray-600">Umsatz</th>
                          <th className="text-right px-4 py-3 font-semibold text-gray-600 hidden md:table-cell">Erster Scan</th>
                          <th className="text-right px-4 py-3 font-semibold text-gray-600 hidden md:table-cell">Letzter Scan</th>
                          <th className="text-right px-4 py-3 font-semibold text-gray-600 hidden md:table-cell">Dauer</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {stats.cashiers.map(c => {
                          const key = c.cashierId === null ? 'null' : String(c.cashierId);
                          const isOpen = expandedCashier === key;
                          return (
                            <Fragment key={key}>
                              <tr className="hover:bg-gray-50">
                                <td className="px-4 py-3 text-gray-800">
                                  <button type="button" onClick={() => toggleCashier(c)} aria-expanded={isOpen}
                                    className="flex items-center gap-1.5 text-left">
                                    <span className={`inline-block text-gray-400 transition-transform ${isOpen ? 'rotate-90' : ''}`}>▶</span>
                                    <span>{c.name}{c.cashierId !== null && <span className="text-gray-400"> #{c.cashierId}</span>}</span>
                                  </button>
                                  <div className="h-1.5 bg-gray-100 rounded-full mt-1.5 w-32 ml-5">
                                    <div className="h-1.5 bg-yellow-500 rounded-full"
                                      style={{ width: `${stats.totals.salesCount > 0 ? (c.salesCount / stats.totals.salesCount) * 100 : 0}%` }} />
                                  </div>
                                </td>
                                <td className="px-4 py-3 text-right text-gray-700 font-medium">{c.salesCount}</td>
                                <td className="px-4 py-3 text-right text-gray-700">{fmt(c.revenue)}</td>
                                <td className="px-4 py-3 text-right text-gray-500 hidden md:table-cell">
                                  {c.firstScan ? new Date(c.firstScan).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) : '–'}
                                </td>
                                <td className="px-4 py-3 text-right text-gray-500 hidden md:table-cell">
                                  {c.lastScan ? new Date(c.lastScan).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) : '–'}
                                </td>
                                <td className="px-4 py-3 text-right text-gray-500 hidden md:table-cell">
                                  {c.firstScan && c.lastScan ? formatDuration(c.firstScan, c.lastScan) : '–'}
                                </td>
                              </tr>
                              {isOpen && (
                                <tr>
                                  <td colSpan={6} className="px-4 py-3 bg-gray-50">
                                    {cashierTx[key] && (
                                      <TransactionList transactions={cashierTx[key]} onStorno={handleStorno} startCollapsed />
                                    )}
                                    {cashierTxLoading[key] ? (
                                      <div className="text-center py-4 text-gray-400">Laden…</div>
                                    ) : cashierTxLoadFailed[key] ? (
                                      <div className="text-center py-4 text-red-500">
                                        Vorgänge konnten nicht geladen werden –{' '}
                                        <button type="button" onClick={() => loadCashierTx(key, cashierTxPaging[key]?.nextCursor ?? null)} className="underline">erneut versuchen</button>
                                      </div>
                                    ) : cashierTxPaging[key]?.nextCursor && (
                                      <div className="text-center mt-3">
                                        <button type="button" onClick={() => loadCashierTx(key, cashierTxPaging[key].nextCursor)}
                                          className="px-3 py-1.5 text-sm rounded-lg border border-gray-300 text-gray-700 hover:bg-gray-100">
                                          Weitere Vorgänge laden ({cashierTx[key]?.length} von {cashierTxPaging[key].totalCount} gezeigt)
                                        </button>
                                      </div>
                                    )}
                                  </td>
                                </tr>
                              )}
                            </Fragment>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}

                <div className="bg-white rounded-xl shadow-sm overflow-hidden mt-4">
                  <button type="button" onClick={toggleCancellations} aria-expanded={cancellationsOpen}
                    className="w-full flex items-center gap-1.5 px-4 py-3 border-b border-gray-200 font-semibold text-gray-700 text-left hover:bg-gray-50">
                    <span className={`inline-block text-gray-400 transition-transform ${cancellationsOpen ? 'rotate-90' : ''}`}>▶</span>
                    Stornos ({cancellations?.length ?? stats.totals.cancelledCount})
                  </button>
                  {cancellationsOpen && (
                    cancellationsLoading
                      ? <div className="text-center py-8 text-gray-400">Laden…</div>
                      : <CancellationTable rows={cancellations ?? []} />
                  )}
                </div>

                <RateTable title="Preisverteilung" rows={stats.priceBands} />
                <RateTable title="Größen & Kategorien" rows={[...stats.categories, ...stats.sizes]} />
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
