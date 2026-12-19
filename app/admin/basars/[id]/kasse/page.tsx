'use client';

import { useState, useEffect, useRef, use, useCallback } from 'react';
import Header from '../../../../components/Header';
import { getNavLinks, type NavUser } from '../../../../lib/navLinks';
import { articleCacheKey, articleCacheEtagKey, staleArticleCacheKeys } from '../../../../lib/scanCache';
import { buildScannerConfig, hasNativeBarcodeDetector, scannerRecoveryAction, scannerTuning, SCANNER_VIEWPORT_HEIGHT, type ScannerTuning } from '../../../../lib/scannerConfig';
import type { LookupArticle } from '../../../../lib/manualLookup';
import ManualLookup from '../../../../components/ManualLookup';
import BonHistory, { type BonView, type LastBon } from './BonHistory';
import ReLoginDialog from './ReLoginDialog';
import { fmt } from '../../../../lib/money';
import { type ScannedArticle, loadCart, saveCart, loadPendingQrCodes, withoutPending, unbookedItems, cacheScanDecision, rejectedSyncAction, acceptedSyncOutcome, cashBalance } from '../../../../lib/kasseCart';

interface PendingTransaction {
  id: string;
  // clientTxId des Kassierversuchs, der offline gespeichert wurde. Kam dieser Versuch doch beim
  // Server an, meldet der Sync seine Buchungen so als gebucht. Fehlt bei älteren Einträgen,
  // dann gilt der Schlüssel.
  clientTxId?: string;
  basarId: string;
  items: ScannedArticle[];
  timestamp: number;
  // Set when a sync attempt got a response from the server but some items could not be
  // resolved (e.g. "Artikel nicht gefunden" for a manually-entered offline QR code).
  // These items are kept so the cash is not silently lost, but they
  // will never resolve automatically — a human has to record the sale manually and then
  // delete the entry.
  needsReview?: boolean;
  // Fehlertext des Servers, wenn er den ganzen Vorgang abgelehnt hat (4xx außer 401).
  reviewReason?: string;
}

// Ein Eintrag aus GET /api/basars/:id/scan-cache (price kommt als Decimal-String).
type ScanCacheArticle = {
  id: string;
  title: string;
  sizeLabel: string | null;
  price: string;
  sellerId: number;
  sellerName: string;
  qrCode: string;
  status: 'AVAILABLE' | 'SOLD';
};

type SoundKind = 'scan' | 'kasse';

const PENDING_SYNC_RETRY_MS = 60_000;

export default function KassePage({ params }: { params: Promise<{ id: string }> }) {
  const { id: basarId } = use(params);
  const [cart, setCart] = useState<ScannedArticle[]>([]);
  const [scanning, setScanning] = useState(false);
  const [scannerError, setScannerError] = useState('');
  const [message, setMessage] = useState('');
  const [messageType, setMessageType] = useState<'success' | 'error' | 'info'>('info');
  const [kassieren, setKassieren] = useState(false);
  const [cashInput, setCashInput] = useState('');
  const [isOnline, setIsOnline] = useState(true);
  const [pendingCount, setPendingCount] = useState(0);
  // Pending transactions that got a server response but still contain unresolved items
  // (e.g. a manually-entered offline QR code that doesn't exist server-side). These
  // require a human to record the sale manually and then delete the entry.
  const [pendingReview, setPendingReview] = useState<{ key: string; tx: PendingTransaction }[]>([]);
  // Manual offline entry state
  const [pendingManualQr, setPendingManualQr] = useState<string | null>(null);
  const [manualTitle, setManualTitle] = useState('');
  const [manualPrice, setManualPrice] = useState('');
  // Manuelle Suche nach Verkäufernummer, wenn ein QR-Code nicht lesbar ist (ManualLookup).
  const [lookupOpen, setLookupOpen] = useState(false);
  // articleCacheRef ist ein Ref – ändert sich sein Inhalt, rendert React nicht neu. Nach dem
  // Auffrischen beim Öffnen der Suche wird deshalb dieser Zähler erhöht.
  const [, setCacheVersion] = useState(0);
  // Visual scan feedback overlay
  const [scanFlash, setScanFlash] = useState<'success' | 'error' | null>(null);
  const [scanLastTitle, setScanLastTitle] = useState('');
  const [scanFlashMessage, setScanFlashMessage] = useState('');
  // Default to admin nav until /api/me resolves – this page is reachable by both admins
  // and cashiers (see middleware.ts), so the nav must be corrected as soon as we know
  // who's asking, to avoid showing a cashier links the middleware would immediately block.
  const [navUser, setNavUser] = useState<NavUser | null>(null);
  // Snapshot des zuletzt erfolgreich kassierten Bons fürs Banner (nur online gebuchte
  // Vorgänge; offline gespeicherte erzeugen bewusst keinen).
  const [lastBon, setLastBon] = useState<LastBon | null>(null);
  const [bonView, setBonView] = useState<BonView>(null);
  // Anmeldung abgelaufen (API antwortet 401): Scannen läuft aus dem Gerätecache weiter, Kassieren
  // und Synchronisieren brauchen eine Neuanmeldung – im Overlay, ohne Seitenwechsel (PWA).
  const [sessionExpired, setSessionExpired] = useState(false);
  const [loginOpen, setLoginOpen] = useState(false);
  // Nach der Neuanmeldung den abgebrochenen Kassiervorgang selbst wieder auslösen.
  const [retryKassieren, setRetryKassieren] = useState(false);
  const wantKassierenAfterLogin = useRef(false);
  // Dieselbe clientTxId für alle Versuche eines Vorgangs (401 → Login → Wiederholung, Neuladen):
  // sie wird mit dem Warenkorb gespeichert und mit ihm wiederhergestellt.
  const kassierTxIdRef = useRef<string | null>(null);
  // Warenkorb vom Gerät wiederhergestellt: Anzahl für den Hinweis (null = kein Hinweis).
  const [restoredCount, setRestoredCount] = useState<number | null>(null);
  // Gespeichert wird erst nach der Wiederherstellung – sonst überschriebe der leere Startzustand
  // den gespeicherten Warenkorb, bevor er gelesen ist.
  const cartReadyRef = useRef(false);
  const [sounds, setSounds] = useState({ scan: true, kasse: true });
  useEffect(() => { setSounds({ scan: soundOn('scan'), kasse: soundOn('kasse') }); }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [stored, pending] = await Promise.all([loadCart(basarId), loadPendingQrCodes()]);
      if (cancelled) return;
      const restored = withoutPending(stored.items, pending);
      // Neues Array auch dann, wenn keine Position übrig bleibt: der Speicher-Effekt schreibt den
      // Korb dann ohne die ausstehenden Positionen. Sonst kämen sie nach dem Sync beim nächsten
      // Laden zurück, mit der clientTxId ihrer Buchung, und "Kassieren" meldete sie als kassiert.
      if (stored.items.length > 0) {
        setCart(prev => {
          const have = new Set(prev.map(c => c.qrCode));
          return [...prev, ...restored.filter(c => !have.has(c.qrCode))];
        });
      }
      if (restored.length > 0) {
        restored.forEach(c => scannedCodesRef.current.add(c.qrCode));
        setRestoredCount(restored.length);
        kassierTxIdRef.current ??= stored.clientTxId;
      }
      cartReadyRef.current = true;
    })();
    return () => { cancelled = true; };
  }, [basarId]);

  useEffect(() => {
    if (!cartReadyRef.current) return;
    void saveCart(basarId, cart, kassierTxIdRef.current);
  }, [cart, basarId]);

  useEffect(() => {
    if (!retryKassieren) return;
    setRetryKassieren(false);
    void handleKassieren();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [retryKassieren]);

  useEffect(() => {
    fetch('/api/me').then(res => res.ok ? res.json() : null).then(me => {
      if (!me) return;
      if (me.role === 'admin') {
        setNavUser({ role: 'admin' });
      } else {
        setNavUser({ role: me.isEmployee ? 'employee' : 'seller', isEmployee: me.isEmployee, isCashier: me.isCashier });
      }
    }).catch(() => { /* ignore – keep admin default */ });
  }, []);

  // Spiegelt `kassieren` für den Scanner-Callback: der entsteht einmal in startScanner und
  // sähe den State mit dem Stand von damals. Ein Artikel, der während des laufenden Kassierens
  // in den Warenkorb käme, ginge mit dem Leeren danach verloren – nicht gebucht, nicht bezahlt.
  const kassierenRef = useRef(false);

  /** true = Artikel abgewiesen, weil gerade kassiert wird. */
  function rejectWhileKassieren(): boolean {
    if (!kassierenRef.current) return false;
    const msg = 'Kassiervorgang läuft – danach erneut erfassen';
    showErrorFlash(msg);
    showMessage(msg, 'error');
    return true;
  }

  function showErrorFlash(msg: string, durationMs = 1200) {
    setScanFlashMessage(msg);
    setScanFlash('error');
    setTimeout(() => setScanFlash(null), durationMs);
    playScanError();
  }
  const scannerRef = useRef<import('html5-qrcode').Html5Qrcode | null>(null);
  // Wartezeit nach einem Treffer – hängt davon ab, wie teuer das Dekodieren auf diesem
  // Gerät ist (siehe app/lib/scannerConfig.ts).
  const tuningRef = useRef<ScannerTuning | null>(null);
  const scannerDivRef = useRef<HTMLDivElement>(null);
  // Ref-based Set tracks scanned codes independently of React state batching
  // This prevents duplicate scans from rapid re-fires of the scanner callback
  const scannedCodesRef = useRef<Set<string>>(new Set());
  const audioCtxRef = useRef<AudioContext | null>(null);
  // In-memory article cache for offline scan lookups
  const articleCacheRef = useRef<Map<string, Omit<ScannedArticle, 'salePrice'>>>(new Map());
  // Tracks when each qrCode was last successfully added (to suppress rapid re-fire noise)
  const scanTimestampsRef = useRef<Map<string, number>>(new Map());

  function getAudioCtx(): AudioContext {
    if (!audioCtxRef.current) {
      audioCtxRef.current = new (window.AudioContext || (window as typeof window & { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
    }
    // iOS startet den Kontext außerhalb einer Nutzergeste „suspended“ – stumm.
    if (audioCtxRef.current.state === 'suspended') void audioCtxRef.current.resume();
    return audioCtxRef.current;
  }

  // Töne pro Gerät abschaltbar (localStorage, Standard: an). Gelesen wird beim Abspielen,
  // nicht aus dem State – der Scanner-Callback hält sonst den Stand vom Scanstart fest.
  function soundOn(kind: SoundKind): boolean {
    try { return localStorage.getItem(`kasse-sound-${kind}`) !== 'off'; } catch { return true; }
  }
  function toggleSound(kind: SoundKind) {
    const next = !sounds[kind];
    try { localStorage.setItem(`kasse-sound-${kind}`, next ? 'on' : 'off'); } catch { /* privater Modus */ }
    setSounds(s => ({ ...s, [kind]: next }));
    if (next) getAudioCtx(); // Geste nutzen, um den Kontext freizuschalten
  }

  function playBeep(frequency: number, duration: number, type: OscillatorType = 'sine', volume = 0.4) {
    try {
      const ctx = getAudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.type = type;
      osc.frequency.value = frequency;
      gain.gain.setValueAtTime(volume, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration);
      osc.start(ctx.currentTime);
      osc.stop(ctx.currentTime + duration);
    } catch { /* ignore – AudioContext blocked */ }
  }

  function playScanSuccess() {
    if (!soundOn('scan')) return;
    playBeep(1200, 0.12, 'sine', 0.35);
  }

  function playScanError() {
    if (!soundOn('scan')) return;
    playBeep(300, 0.15, 'square', 0.3);
    setTimeout(() => playBeep(250, 0.2, 'square', 0.3), 170);
  }

  function playKassierenSound() {
    if (!soundOn('kasse')) return;
    // Cash register "ding": two ascending tones
    playBeep(880, 0.15, 'sine', 0.45);
    setTimeout(() => playBeep(1320, 0.25, 'sine', 0.45), 160);
  }

  // Track online status + keep article cache warm
  useEffect(() => {
    setIsOnline(navigator.onLine);
    purgeForeignCaches();
    loadArticleCache();
    // Ausstehende Verkäufe auch übertragen, wenn das Gerät schon mit Netz startet oder die App
    // aus dem Hintergrund zurückkommt – das online-Ereignis feuert dann nicht.
    if (navigator.onLine) { cacheBasarArticles(); syncPending(); }
    const handleOnline = () => { setIsOnline(true); syncPending(); cacheBasarArticles(); };
    const handleOffline = () => setIsOnline(false);
    const handleVisible = () => { if (document.visibilityState === 'visible' && navigator.onLine) syncPending(); };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    document.addEventListener('visibilitychange', handleVisible);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      document.removeEventListener('visibilitychange', handleVisible);
    };
  }, []);

  // Load pending count + review list from IndexedDB on mount
  useEffect(() => { loadPendingCount(); loadPendingReview(); }, []);

  async function loadPendingCount() {
    try {
      const { keys, get } = await import('idb-keyval');
      const allKeys = await keys();
      const pendingKeys = allKeys.filter(k => String(k).startsWith('pending-sale-'));
      let count = 0;
      for (const key of pendingKeys) {
        const tx = await get<PendingTransaction>(key);
        if (tx && !tx.needsReview) count++;
      }
      setPendingCount(count);
    } catch { /* ignore */ }
  }

  async function loadPendingReview() {
    try {
      const { keys, get } = await import('idb-keyval');
      const allKeys = await keys();
      const pendingKeys = allKeys.filter(k => String(k).startsWith('pending-sale-'));
      const reviews: { key: string; tx: PendingTransaction }[] = [];
      for (const key of pendingKeys) {
        const tx = await get<PendingTransaction>(key);
        if (tx?.needsReview) reviews.push({ key: String(key), tx });
      }
      setPendingReview(reviews);
    } catch { /* ignore */ }
  }

  async function handleDeletePendingReview(key: string) {
    if (!confirm('Eintrag wirklich löschen? Stelle sicher, dass der Verkauf manuell nachgetragen wurde.')) return;
    try {
      const { del } = await import('idb-keyval');
      await del(key);
      loadPendingReview();
    } catch { /* ignore */ }
  }

  // Load cached article list from IndexedDB into memory (fast, no network)
  async function loadArticleCache() {
    try {
      const { get } = await import('idb-keyval');
      const cached = await get<Array<Omit<ScannedArticle, 'salePrice'>>>(articleCacheKey(basarId));
      if (cached) articleCacheRef.current = new Map(cached.map(a => [a.qrCode, a]));
    } catch { /* ignore */ }
  }

  // Artikelcaches vergangener Basare löschen – sie werden nie wieder gelesen, enthalten aber
  // die Verkäufernamen und liegen auf dem Privatgerät eines Helfers.
  // ponytail: läuft beim Öffnen der Kasse. Wer die Kasse nach dem letzten Basar nie wieder
  // öffnet, behält dessen Cache – dafür bräuchte es einen Service Worker oder eine
  // Ablauf-Prüfung beim Login.
  async function purgeForeignCaches() {
    try {
      const { keys, del } = await import('idb-keyval');
      const stale = staleArticleCacheKeys((await keys()).map(String), basarId);
      for (const key of stale) await del(key);
    } catch { /* ignore */ }
  }

  // Fetch all articles for this basar and persist them in IndexedDB for offline use.
  // Uses the minimal scan-cache projection (same shape for admin and cashier callers – see
  // app/api/basars/[id]/scan-cache/route.ts) and sends the last stored ETag so a 304 short-
  // circuits the download when nothing changed. handleOnline fires on every WiFi flap, so
  // avoiding a repeated multi-MB re-fetch here matters.
  async function cacheBasarArticles() {
    try {
      const { get, set } = await import('idb-keyval');
      const storedEtag = await get<string>(articleCacheEtagKey(basarId));
      const res = await fetch(`/api/basars/${basarId}/scan-cache`, {
        headers: storedEtag ? { 'If-None-Match': storedEtag } : {},
      });
      if (res.status === 304) return; // cache already up to date – keep existing IndexedDB contents
      if (res.status === 401) setSessionExpired(true);
      if (!res.ok) return;
      const data = await res.json();
      const articles: Array<Omit<ScannedArticle, 'salePrice'>> = (data.articles ?? []).map((a: ScanCacheArticle) => ({
        id: a.id,
        title: a.title,
        sizeLabel: a.sizeLabel ?? undefined,
        price: Number(a.price),
        sellerId: a.sellerId ?? 0,
        sellerName: a.sellerName ?? '',
        qrCode: a.qrCode,
        basarId,
        status: a.status,
      }));
      await set(articleCacheKey(basarId), articles);
      const newEtag = res.headers.get('etag');
      if (newEtag) await set(articleCacheEtagKey(basarId), newEtag);
      articleCacheRef.current = new Map(articles.map(a => [a.qrCode, a]));
    } catch { /* ignore */ }
  }

  // Mehrere Auslöser (Start, online, Sichtbarkeit, Timer, Knopf) dürfen nicht parallel laufen:
  // zwei Läufe sendeten denselben Vorgang zweimal und schrieben ihn gegenseitig um.
  const syncRunningRef = useRef(false);
  const syncPending = useCallback(async () => {
    if (syncRunningRef.current) return;
    syncRunningRef.current = true;
    try {
      const { keys, get, set, del } = await import('idb-keyval');
      const allKeys = await keys();
      const pendingKeys = allKeys.filter(k => String(k).startsWith('pending-sale-'));
      for (const key of pendingKeys) {
        const tx = await get<PendingTransaction>(key);
        // needsReview entries require manual handling – never auto-retried
        if (!tx || tx.needsReview) continue;
        try {
          const clientTxId = tx.clientTxId ?? String(key);
          const res = await fetch(`/api/basars/${tx.basarId}/sales`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            // Ebenfalls ohne salePrice – auch eine nachgereichte Offline-Buchung rechnet mit
            // dem Preis aus der Datenbank, nicht mit dem, der im Gerät lag.
            // soldAt: when the cash was taken, not when the sync ran. The server bounds it.
            body: JSON.stringify({
              items: tx.items.map(i => ({ qrCode: i.qrCode })),
              clientTxId,
              soldAt: Number.isFinite(tx.timestamp) ? new Date(tx.timestamp).toISOString() : undefined,
            }),
          });
          if (res.ok) {
            // "Artikel nicht gefunden" (offline QR code unknown to the server) or an unreadable
            // answer means the cash was collected but not provably recorded: keep it for review.
            const outcome = acceptedSyncOutcome(tx.items, await res.json().catch(() => null), tx.clientTxId !== undefined);
            if (outcome.kind === 'booked') {
              await del(key);
            } else {
              await set(key, { ...tx, items: outcome.items, needsReview: true, reviewReason: outcome.reason } as PendingTransaction);
            }
            continue;
          }
          const action = rejectedSyncAction(res.status);
          // Anmeldung abgelaufen: Vorgang unangetastet lassen (nicht als "Prüfung" markieren, nicht
          // löschen) – nach der Neuanmeldung wird normal synchronisiert. Weiter versuchen lohnt nicht.
          if (action === 'relogin') { setSessionExpired(true); break; }
          if (action === 'review') {
            const data = await res.json().catch(() => ({}));
            await set(key, { ...tx, needsReview: true, reviewReason: data.error || `Vom Server abgelehnt (${res.status})` } as PendingTransaction);
          }
          // 'retry' (5xx): Vorgang bleibt unverändert für den nächsten Sync
        } catch { /* keep for next sync */ }
      }
    } catch { /* ignore */ } finally {
      syncRunningRef.current = false;
      loadPendingCount();
      loadPendingReview();
    }
  }, []);

  // Nach einem 5xx bleibt ein Vorgang ausstehend; ohne neuen Auslöser bliebe er es bis zum
  // nächsten Netzwechsel. Bei abgelaufener Anmeldung bringt ein Versuch nichts.
  useEffect(() => {
    if (pendingCount === 0 || !isOnline || sessionExpired) return;
    const timer = setInterval(() => { void syncPending(); }, PENDING_SYNC_RETRY_MS);
    return () => clearInterval(timer);
  }, [pendingCount, isOnline, sessionExpired, syncPending]);

  async function startScanner() {
    setScannerError('');
    setScanning(true);
    try {
      const { Html5Qrcode } = await import('html5-qrcode');
      const scanner = new Html5Qrcode('qr-reader-container');
      scannerRef.current = scanner;
      // Einstellungen richten sich danach, ob das Gerät einen nativen Decoder hat – ohne ihn
      // (iOS Safari) läuft ZXing in JavaScript auf dem Hauptthread. Begründung der Werte in
      // app/lib/scannerConfig.ts.
      const tuning = scannerTuning(hasNativeBarcodeDetector());
      tuningRef.current = tuning;
      await scanner.start(
        { facingMode: 'environment' },
        buildScannerConfig(tuning),
        async (decodedText: string) => {
          try { await scanner.pause(); } catch { /* ignore */ }
          const resumeDelay = await handleQrScan(decodedText);
          if (resumeDelay > 0) await new Promise(r => setTimeout(r, resumeDelay));
          try { await scanner.resume(); } catch { /* ignore */ }
        },
        () => { /* ignore frequent scan errors */ }
      );
    } catch (err) {
      setScannerError('Kamera nicht verfügbar: ' + ((err instanceof Error && err.message) || String(err)));
      setScanning(false);
    }
  }

  async function stopScanner() {
    if (scannerRef.current) {
      try { await scannerRef.current.stop(); } catch { /* ignore */ }
      scannerRef.current = null;
    }
    setScanning(false);
  }

  useEffect(() => { return () => { stopScanner(); }; }, []);

  // iOS Safari hält den Kamerastream an, sobald die Seite in den Hintergrund geht (App-Wechsel,
  // Sperrbildschirm, Anruf). Beim Zurückkehren bleibt das <video> pausiert oder der Track ist
  // beendet – html5-qrcode merkt davon nichts und dekodiert weiter dasselbe Standbild.
  // Ohne diese Behandlung bleibt die Kasse eingefroren, bis jemand die Seite neu lädt.
  useEffect(() => {
    async function recover() {
      if (document.visibilityState !== 'visible') return;
      if (!scannerRef.current) return; // Scanner gar nicht gestartet – nichts zu tun
      const video = scannerDivRef.current?.querySelector('video');
      switch (scannerRecoveryAction(video)) {
        case 'ok':
          return;
        case 'resume':
          try { await video!.play(); } catch { await stopScanner(); await startScanner(); }
          return;
        case 'restart':
          await stopScanner();
          await startScanner();
      }
    }
    document.addEventListener('visibilitychange', recover);
    return () => document.removeEventListener('visibilitychange', recover);
  }, []);

  async function handleQrScan(qrCode: string): Promise<number> {
    // Deduplicate: code already in cart
    if (scannedCodesRef.current.has(qrCode)) {
      // Rapid re-fire from scanner (same code still in frame) → silent ignore
      const lastTime = scanTimestampsRef.current.get(qrCode) ?? 0;
      if (Date.now() - lastTime < 3000) return 0;
      // Intentional re-scan after some time → show error flash
      showErrorFlash('Bereits im Warenkorb');
      return 1000;
    }
    // Reserve immediately to block concurrent scans of the same code
    scannedCodesRef.current.add(qrCode);
    try {
      // basarId: nur in diesem Basar suchen – sonst konnte bei zwei aktiven Basaren (Testbasar
      // neben dem echten) der Artikel mit demselben QR-Code aus dem anderen kommen.
      const res = await fetch(`/api/articles/scan/${encodeURIComponent(qrCode)}?basarId=${encodeURIComponent(basarId)}`);
      // Anmeldung abgelaufen: kein Fehler, sondern wie offline aus dem Gerätecache übernehmen.
      if (res.status === 401) {
        setSessionExpired(true);
        return scanFromCache(qrCode, true);
      }
      const data = await res.json();
      if (!res.ok) {
        scannedCodesRef.current.delete(qrCode);
        const msg = data.error || 'Fehler beim Laden des Artikels';
        showMessage(msg, 'error');
        showErrorFlash(msg);
        return 1000;
      }
      if (rejectWhileKassieren()) {
        scannedCodesRef.current.delete(qrCode);
        return 1000;
      }
      // Neueste Position nach oben: der Warenkorb steht unter dem Scanner, angehängt landete
      // der eben gescannte Artikel mit jedem Scan weiter unten und ab etwa zehn Positionen
      // außerhalb des Bildschirms – man musste scrollen, um zu sehen, was gerade erfasst
      // wurde. Die Reihenfolge ist rein für die Anzeige; der Kassiervorgang behandelt jede
      // Position einzeln und der Verkaufszeitpunkt kommt aus der Datenbank.
      setCart(prev => [{ ...data, salePrice: data.price }, ...prev]);
      scanTimestampsRef.current.set(qrCode, Date.now());
      setScanLastTitle(data.title);
      setScanFlash('success');
      setTimeout(() => setScanFlash(null), 1400);
      playScanSuccess();
      // Kurze Pause, damit derselbe Code nicht sofort erneut auslöst.
      return tuningRef.current?.resumeDelayMs ?? 600;
    } catch {
      // When offline: try the local article cache first
      return scanFromCache(qrCode, false);
    }
  }

  // Scan ohne Serverantwort: offline (fetch warf) oder Anmeldung abgelaufen (401).
  function scanFromCache(qrCode: string, sessionOver: boolean): number {
    const cached = articleCacheRef.current.get(qrCode);
    const decision = cacheScanDecision(cached);
    if (decision === 'sold') {
      // Cache says this article was already sold as of the last sync – don't let it be
      // scanned into the cart again (it would just get rejected once synced anyway).
      scannedCodesRef.current.delete(qrCode);
      showErrorFlash('Bereits verkauft (laut Cache)');
      return 1000;
    } else if (decision === 'use' && cached) {
      if (rejectWhileKassieren()) {
        scannedCodesRef.current.delete(qrCode);
        return 1000;
      }
      setCart(prev => [{ ...cached, salePrice: cached.price }, ...prev]);
      scanTimestampsRef.current.set(qrCode, Date.now());
      setScanLastTitle(cached.title + (sessionOver ? ' (Cache)' : ' (offline)'));
      setScanFlash('success');
      setTimeout(() => setScanFlash(null), 1400);
      playScanSuccess();
      return tuningRef.current?.resumeDelayMs ?? 600;
    } else if (sessionOver) {
      scannedCodesRef.current.delete(qrCode);
      showErrorFlash('Nicht im Cache – bitte neu anmelden');
      showMessage('Anmeldung abgelaufen und Artikel nicht im Cache – bitte neu anmelden', 'error');
      return 1000;
    } else if (!navigator.onLine) {
      setPendingManualQr(qrCode);
      showMessage('Offline: Artikel nicht im Cache – bitte manuell eingeben', 'info');
      return 0;
    } else {
      scannedCodesRef.current.delete(qrCode);
      showErrorFlash('Netzwerkfehler beim Scannen');
      showMessage('Netzwerkfehler beim Scannen', 'error');
      return 1000;
    }
  }

  async function openLookup() {
    setLookupOpen(true);
    // Verkäufe an anderen Kassen seit dem letzten Abgleich nachziehen. Kostet bei
    // unverändertem Bestand nur ein 304 (ETag), siehe cacheBasarArticles.
    if (navigator.onLine) {
      await cacheBasarArticles();
      setCacheVersion(v => v + 1);
    }
  }

  /**
   * Übernimmt einen manuell gefundenen Artikel exakt wie einen Scan – über handleQrScan,
   * damit Doppelprüfung, Serverabgleich (online) und Cache-Pfad (offline) dieselben bleiben.
   * Ob es geklappt hat, zeigt scannedCodesRef: handleQrScan reserviert den Code und gibt ihn
   * bei jedem Fehler wieder frei. Eine Rückmeldung braucht es eigens, weil der grüne Haken
   * von handleQrScan im Kamerafenster erscheint – und das ist bei manueller Eingabe oft zu.
   */
  async function handleLookupSelect(article: LookupArticle) {
    await handleQrScan(article.qrCode);
    if (scannedCodesRef.current.has(article.qrCode)) {
      showMessage(`✓ ${article.title} hinzugefügt`, 'success');
      setLookupOpen(false);
    }
  }

  function showMessage(text: string, type: 'success' | 'error' | 'info') {
    setMessage(text);
    setMessageType(type);
    setTimeout(() => setMessage(''), 3000);
  }

  function handleManualAdd() {
    if (!pendingManualQr || !manualTitle) return;
    const price = parseFloat(manualPrice);
    if (isNaN(price) || price < 0) return;
    // Eingaben bleiben stehen: nach dem Kassieren genügt ein erneuter Klick.
    if (rejectWhileKassieren()) return;
    setCart(prev => [{
      id: `manual-${Date.now()}`,
      title: manualTitle,
      price,
      salePrice: price,
      sellerId: 0,
      sellerName: 'Manuell',
      qrCode: pendingManualQr,
      basarId,
    }, ...prev]);
    scannedCodesRef.current.add(pendingManualQr);
    showMessage(`✓ "${manualTitle}" manuell hinzugefügt (Preis geschätzt)`, 'success');
    playScanSuccess();
    setPendingManualQr(null);
    setManualTitle('');
    setManualPrice('');
  }

  async function handleKassieren() {
    // Zwei gleichzeitige Aufrufe (Doppeltipp vor dem Neurendern): der zuerst fertige gäbe im
    // finally die Sperre frei, während der andere noch läuft.
    if (cart.length === 0 || kassierenRef.current) return;
    kassierenRef.current = true;
    setKassieren(true);
    // Die Route bucht Article.price aus der Datenbank und liest keinen Preis aus dem Body
    // (app/api/basars/[id]/sales/route.ts): den Preis bestimmt das Etikett, nicht die Kasse.
    const items = cart.map(i => ({ qrCode: i.qrCode }));
    // Dieselbe ID für Wiederholungen desselben Vorgangs (Neuanmeldung, Doppelklick); erst nach
    // einer Serverantwort bzw. dem Offline-Speichern beginnt ein neuer.
    const clientTxId = (kassierTxIdRef.current ??= crypto.randomUUID());
    try {
      // Vor dem Senden speichern: wird die Seite neu geladen, bevor die Antwort da ist, sendet
      // der wiederhergestellte Warenkorb dieselbe Id, und der Server erkennt seine Buchungen.
      if (cartReadyRef.current) await saveCart(basarId, cart, clientTxId);
      const res = await fetch(`/api/basars/${basarId}/sales`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items, clientTxId }),
      });
      if (res.status === 401) {
        // Anmeldung abgelaufen: NICHT offline speichern (der Vorgang würde beim Sync ebenfalls
        // scheitern), Warenkorb behalten, Neuanmeldung anbieten und danach selbst wiederholen.
        setSessionExpired(true);
        wantKassierenAfterLogin.current = true;
        setLoginOpen(true);
        return;
      }
      if (res.status === 403) {
        showMessage('Dieses Konto darf nicht kassieren', 'error');
        return;
      }
      if (res.ok) {
        kassierTxIdRef.current = null;
        const data = await res.json();
        const failedCount = data.results.filter((r: { success?: boolean; error?: string }) => r.error).length;
        // results[i] gehört zu cart[i]; ins Banner kommen nur die gebuchten Positionen.
        const booked = cart.filter((_, idx) => !data.results[idx]?.error);
        if (booked.length > 0) {
          setLastBon({
            txId: clientTxId,
            at: new Date().toISOString(),
            count: booked.length,
            total: booked.reduce((sum, i) => sum + i.salePrice, 0),
          });
        }
        if (failedCount > 0) {
          // Gebuchte Positionen verlassen den Warenkorb, die nicht gebuchten bleiben (und damit
          // gespeichert) – ein erneutes Kassieren scheiterte sonst an den schon gebuchten.
          const remaining = unbookedItems(cart, data.results);
          setCart(remaining);
          scannedCodesRef.current = new Set(remaining.map(i => i.qrCode));
          showMessage(`${cart.length - failedCount} kassiert, ${failedCount} Fehler – die Positionen mit Fehler bleiben im Warenkorb`, 'error');
        } else {
          showMessage(`✓ ${cart.length} Artikel kassiert – Gesamt: ${fmt(totalAmount)}`, 'success');
          playKassierenSound();
          setCart([]);
          scannedCodesRef.current.clear();
          scanTimestampsRef.current.clear();
          setCashInput('');
        }
      } else if (!navigator.onLine) {
        // Genuinely offline → queue for later sync
        await saveOffline(clientTxId);
      } else {
        // Online but the server rejected/failed the request (4xx or 5xx). Do NOT queue
        // this offline – a 5xx while online is retryable and queuing it could poison an
        // offline transaction forever. Show the error and keep the cart so the cashier
        // can just press "Kassieren" again.
        const data = await res.json().catch(() => ({}));
        showMessage(data.error || `Fehler beim Kassieren (${res.status})`, 'error');
      }
    } catch {
      // Network error (fetch threw) → save offline
      await saveOffline(clientTxId);
    } finally {
      kassierenRef.current = false;
      setKassieren(false);
    }
  }

  async function saveOffline(clientTxId: string) {
    try {
      const { set } = await import('idb-keyval');
      const key = `pending-sale-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      // Reihenfolge: erst den Offline-Vorgang schreiben, dann (setCart([]) → Effekt) den
      // gespeicherten Warenkorb löschen. Ein Absturz dazwischen lässt beide Kopien zurück; beim
      // Wiederherstellen filtert loadPendingQrCodes die Doppelten heraus.
      await set(key, { id: key, clientTxId, basarId, items: cart, timestamp: Date.now() } as PendingTransaction);
      kassierTxIdRef.current = null;
      setPendingCount(p => p + 1);
      playKassierenSound();
    setCart([]);
    scannedCodesRef.current.clear();
    scanTimestampsRef.current.clear();
    setCashInput('');
    showMessage('Offline gespeichert – wird synchronisiert wenn du wieder online bist', 'info');
    } catch {
      showMessage('Fehler beim Offline-Speichern', 'error');
    }
  }

  function clearCartWithConfirm() {
    if (!confirm('Warenkorb leeren?')) return;
    setCart([]);
    scannedCodesRef.current.clear();
    scanTimestampsRef.current.clear();
    setCashInput('');
    setRestoredCount(null);
    kassierTxIdRef.current = null;
  }

  function removeFromCart(item: ScannedArticle) {
    setCart(prev => prev.filter(c => c.id !== item.id));
    scannedCodesRef.current.delete(item.qrCode);
  }

  const totalAmount = cart.reduce((sum, i) => sum + i.salePrice, 0);
  const balance = cashBalance(cashInput, totalAmount);

  const msgColors = { success: 'bg-green-100 text-green-800 border-green-200', error: 'bg-red-100 text-red-800 border-red-200', info: 'bg-blue-100 text-blue-800 border-blue-200' };

  return (
    <div className="min-h-screen bg-gray-50">
      <Header links={getNavLinks(navUser, 'kasse')} />
      {/* Status bar */}
      <div className={`text-center text-xs py-1 font-medium ${isOnline ? 'bg-green-500 text-white' : 'bg-orange-500 text-white'}`}>
        {isOnline
          ? `● Online${articleCacheRef.current.size > 0 ? ` · ${articleCacheRef.current.size} gecacht` : ''}`
          : `● Offline · ${articleCacheRef.current.size > 0 ? `${articleCacheRef.current.size} im Cache` : 'Kein Cache'}`}
        {pendingCount > 0 && ` · ${pendingCount} Sync ausstehend`}
      </div>

      {sessionExpired && (
        <div className="flex items-center justify-between gap-2 bg-amber-100 border-b border-amber-300 text-amber-900 text-sm px-3 py-2">
          <span>Anmeldung abgelaufen – Scannen geht weiter, zum Kassieren bitte neu anmelden.</span>
          <button onClick={() => { wantKassierenAfterLogin.current = false; setLoginOpen(true); }}
            className="flex-shrink-0 px-3 py-1 bg-amber-500 hover:bg-amber-600 text-white font-medium rounded-lg">Anmelden</button>
        </div>
      )}
      {loginOpen && (
        <ReLoginDialog
          onCancel={() => { wantKassierenAfterLogin.current = false; setLoginOpen(false); }}
          onSuccess={() => {
            setLoginOpen(false);
            setSessionExpired(false);
            if (wantKassierenAfterLogin.current) { wantKassierenAfterLogin.current = false; setRetryKassieren(true); }
            // Liegengebliebene Offline-Vorgänge und Artikelcache jetzt nachziehen.
            syncPending();
            cacheBasarArticles();
          }}
        />
      )}

      <div className="max-w-2xl mx-auto p-2">
        {restoredCount !== null && cart.length > 0 && (
          <div className="mb-2 px-3 py-2 rounded-lg border bg-blue-50 border-blue-300 text-blue-900 text-sm">
            <p className="font-semibold mb-2">Warenkorb von vorhin wiederhergestellt ({restoredCount} Artikel)</p>
            <div className="flex gap-2">
              <button onClick={() => setRestoredCount(null)} className="flex-1 px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white font-medium rounded-lg">Weiter</button>
              <button onClick={clearCartWithConfirm} className="px-3 py-1.5 bg-gray-200 hover:bg-gray-300 text-gray-700 font-medium rounded-lg">Leeren</button>
            </div>
          </div>
        )}
        {message && (
          <div className={`mb-2 px-3 py-2 rounded-lg text-sm font-medium border ${msgColors[messageType]}`}>
            {message}
          </div>
        )}

        <BonHistory basarId={basarId} lastBon={lastBon} isAdmin={navUser?.role === 'admin'} view={bonView} setView={setBonView} onOpen={stopScanner} />

        {/* QR Scanner */}
        <div className="bg-white rounded-xl shadow-md p-3 mb-2">
          {/* Seit drei Knöpfe in der Zeile stehen (Verkäufe, Manuell, Scannen), passt sie am Handy
              nicht mehr auf eine Zeile: globals.css setzt dort für jeden Button 16 px Schrift und
              44 px Mindesthöhe (Fingerziel, kein iOS-Zoom) und überstimmt damit text-xs. Die drei
              Knöpfe brauchen so gemessen 351 px, die Karte bietet bei 320 px Bildschirm 280 px –
              „▶ Scannen", der wichtigste Knopf der Kasse, ragte 51–71 px über den Rand.
              Deshalb am Handy: Knöpfe in eigener, voller Zeile, die selbst umbrechen darf. */}
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold text-gray-600">QR-Scanner</span>
              {cart.length > 0 && (
                <span className="text-sm font-bold text-green-600">{fmt(totalAmount)}</span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
              <button
                onClick={() => { stopScanner(); setBonView('list'); }}
                className="flex-1 sm:flex-none px-3 py-1 whitespace-nowrap rounded-lg font-medium text-xs transition-colors bg-gray-100 text-gray-700 hover:bg-gray-200"
              >
                🧾 Verkäufe
              </button>
              <button
                onClick={lookupOpen ? () => setLookupOpen(false) : openLookup}
                className={`flex-1 sm:flex-none px-3 py-1 whitespace-nowrap rounded-lg font-medium text-xs transition-colors ${lookupOpen ? 'bg-blue-600 text-white' : 'bg-blue-100 text-blue-800 hover:bg-blue-200'}`}
              >
                ⌨ Manuell
              </button>
              <button
                onClick={scanning ? stopScanner : startScanner}
                className={`flex-1 sm:flex-none px-3 py-1 whitespace-nowrap rounded-lg font-medium text-xs transition-colors ${scanning ? 'bg-red-100 text-red-700 hover:bg-red-200' : 'bg-yellow-500 hover:bg-yellow-600 text-gray-900'}`}
              >
                {scanning ? '■ Stop' : '▶ Scannen'}
              </button>
            </div>
          </div>
          <div className="flex gap-4 mb-2 text-xs text-gray-600">
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={sounds.scan} onChange={() => toggleSound('scan')} />
              🔊 Scan-Piep
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={sounds.kasse} onChange={() => toggleSound('kasse')} />
              🔔 Kassen-Ding
            </label>
          </div>

          {scannerError && <p className="text-red-600 text-sm mb-2">{scannerError}</p>}

          {lookupOpen && (
            <ManualLookup
              articles={[...articleCacheRef.current.values()]}
              inCart={new Set(cart.map(c => c.qrCode))}
              onSelect={handleLookupSelect}
              onClose={() => setLookupOpen(false)}
            />
          )}

          {/* Offline manual entry – shown when scanned QR is not in local cache */}
          {pendingManualQr && (
            <div className="mb-3 p-3 bg-yellow-50 border border-yellow-200 rounded-lg">
              <p className="text-sm font-medium text-yellow-800 mb-1">⚠ Offline: Artikel nicht im Cache – manuell eingeben:</p>
              <p className="text-xs text-yellow-800 mb-2">
                Der Preis ist nur eine Schätzung für die Summe. Gebucht wird später der Preis aus der Datenbank; ist der Code dort unbekannt, landet der Verkauf in der Prüfung.
              </p>
              <input
                type="text"
                placeholder="Artikelbezeichnung"
                value={manualTitle}
                onChange={e => setManualTitle(e.target.value)}
                className="w-full border border-gray-300 rounded px-2 py-1.5 text-sm mb-2 focus:outline-none focus:ring-1 focus:ring-yellow-500"
              />
              <div className="flex gap-2 items-center">
                <input
                  type="number"
                  placeholder="Preis ca."
                  min="0"
                  step="0.10"
                  value={manualPrice}
                  onChange={e => setManualPrice(e.target.value)}
                  className="w-24 border border-gray-300 rounded px-2 py-1.5 text-sm text-right focus:outline-none focus:ring-1 focus:ring-yellow-500"
                />
                <span className="text-sm text-gray-500">€</span>
                <button
                  onClick={handleManualAdd}
                  disabled={!manualTitle || !manualPrice}
                  className="flex-1 px-3 py-1.5 bg-yellow-500 text-white text-sm font-medium rounded hover:bg-yellow-600 disabled:opacity-50"
                >
                  Hinzufügen
                </button>
                <button
                  onClick={() => { setPendingManualQr(null); setManualTitle(''); setManualPrice(''); scannedCodesRef.current.delete(pendingManualQr!); }}
                  className="px-2 py-1.5 bg-gray-200 text-gray-600 text-sm rounded hover:bg-gray-300"
                >✕</button>
              </div>
            </div>
          )}

          {/* Sichtbarer Kameraausschnitt: fester Querformat-Streifen statt der vollen
              Vorschau. Im Hochformat liefert ein Handy ein hohes Bild, das früher fast den
              ganzen Bildschirm einnahm und den Warenkorb darunter schob. Beschnitten wird
              nur der Rahmen – das <video> behält sein Seitenverhältnis, weil html5-qrcode
              sonst den falschen Bildausschnitt dekodiert (siehe SCANNER_VIEWPORT_HEIGHT). */}
          <div
            ref={scannerDivRef}
            className={`w-full rounded-lg bg-gray-100 relative overflow-hidden ${scanning ? 'block' : 'hidden'}`}
            style={{ height: scanning ? SCANNER_VIEWPORT_HEIGHT : 0 }}
          >
            {/* Vertikal zentriert: gezeigt wird die Mitte des Bildes – dort sitzt auch das
                Suchfenster, das html5-qrcode mittig in die Vorschau legt. */}
            <div className="absolute inset-x-0 top-1/2 -translate-y-1/2">
              <div id="qr-reader-container" className="w-full" />
            </div>

            {scanFlash && (
              <div className={`absolute inset-0 z-10 flex flex-col items-center justify-center pointer-events-none
                ${scanFlash === 'success' ? 'bg-green-500/85' : 'bg-red-500/85'}`}>
                {scanFlash === 'success' ? (
                  <>
                    <span className="text-white font-bold" style={{ fontSize: '4rem', lineHeight: 1 }}>✓</span>
                    <span className="text-white font-bold text-base text-center px-6 mt-2 drop-shadow">{scanLastTitle}</span>
                  </>
                ) : (
                  <>
                    <span className="text-white font-bold" style={{ fontSize: '3.5rem', lineHeight: 1 }}>✕</span>
                    <span className="text-white font-bold text-sm text-center px-6 mt-2 drop-shadow">{scanFlashMessage}</span>
                  </>
                )}
              </div>
            )}
          </div>

          {!scanning && (
            <p className="text-gray-400 text-xs text-center py-3">▶ Scannen drücken um Artikel zu scannen</p>
          )}
        </div>

        {/* Cart */}
        <div className="bg-white rounded-xl shadow-md p-3 mb-2">
          <div className="flex items-center justify-between mb-2">
            <h2 className="text-sm font-semibold text-gray-700">Warenkorb ({cart.length}){cart.length > 0 && <span className="ml-2 font-bold text-green-600">{fmt(totalAmount)}</span>}</h2>
            {cart.length > 0 && (
              <button onClick={clearCartWithConfirm}
                className="text-xs text-red-500 hover:underline">Leeren</button>
            )}
          </div>

          {cart.length === 0 ? (
            <p className="text-gray-400 text-xs text-center py-3">Noch keine Artikel gescannt</p>
          ) : (
            <div className="space-y-1.5">
              {cart.map(item => (
                <div key={item.qrCode} className="flex items-center gap-2 p-2 bg-gray-50 rounded-lg">
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-gray-800 truncate">{item.title}</p>
                    <p className="text-xs text-gray-400">#{item.sellerId}{item.sizeLabel && ` · ${item.sizeLabel}`}</p>
                  </div>
                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    {/* Reine Anzeige, kein Eingabefeld: Preise stehen am Artikel, die Kasse zeigt
                        sie nur. Ein <input> lässt sich beim Antippen versehentlich ändern (aus
                        12,50 wird durch eine getippte Ziffer 712,50), und gebucht wird ohnehin
                        der Artikelpreis – Anzeige und Buchung liefen dann auseinander. */}
                    <span className="w-20 text-right text-sm font-semibold text-gray-800 whitespace-nowrap">{fmt(item.salePrice)}</span>
                    <button type="button" onClick={() => removeFromCart(item)} className="text-red-400 hover:text-red-600 transition-colors" title="Entfernen">
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Checkout */}
        {cart.length > 0 && (
          <div className="bg-white rounded-xl shadow-md p-3 mb-2">
            {/* Dieselbe Angabe wie im Kopf des Warenkorbs, absichtlich doppelt: bei vollem
                Warenkorb ist der Kopf längst aus dem Bild gescrollt, und beim Kassieren braucht
                man Anzahl und Summe genau hier – neben dem Feld für das erhaltene Geld. */}
            <div className="flex items-baseline justify-between gap-3 mb-3 pb-3 border-b border-gray-100">
              <span className="text-sm font-semibold text-gray-700">Warenkorb ({cart.length})</span>
              <span className="text-2xl font-extrabold text-green-600 whitespace-nowrap">{fmt(totalAmount)}</span>
            </div>
            {/* Change calculator */}
            <div className="mb-3">
              <label className="block text-sm font-medium text-gray-700 mb-1">Betrag erhalten:</label>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min="0"
                  step="0.10"
                  value={cashInput}
                  onChange={e => setCashInput(e.target.value)}
                  placeholder="0,00"
                  className="flex-1 border border-gray-300 rounded-lg px-3 py-2 text-right font-semibold focus:outline-none focus:ring-2 focus:ring-yellow-500"
                />
                <span className="text-sm font-medium text-gray-700">€</span>
              </div>
            </div>
            {balance !== null && (
              <div className={`text-center font-bold text-lg py-2 rounded-lg mb-3 ${balance.kind === 'change' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
                {balance.kind === 'change' ? `Rückgeld: ${fmt(balance.amount)}` : `Zu wenig: ${fmt(balance.amount)}`}
              </div>
            )}

            <button
              onClick={handleKassieren}
              disabled={kassieren}
              className="w-full py-3 bg-green-500 hover:bg-green-600 text-white text-lg font-bold rounded-xl shadow-lg transition-all hover:scale-[1.01] disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {kassieren ? 'Kassiert…' : `✓ Kassieren (${fmt(totalAmount)})`}
            </button>
          </div>
        )}

        {pendingCount > 0 && isOnline && (
          <div className="bg-orange-50 border border-orange-200 rounded-xl p-3 text-center">
            <p className="text-orange-700 text-sm font-medium">{pendingCount} Offline-Transaktion(en) ausstehend</p>
            <button onClick={syncPending} className="mt-1.5 px-4 py-1 bg-orange-500 hover:bg-orange-600 text-white text-sm rounded-lg transition-colors">
              Jetzt synchronisieren
            </button>
          </div>
        )}

        {/* Pending-review: items whose cash was collected but could not be recorded server-side */}
        {pendingReview.length > 0 && (
          <div className="bg-red-50 border border-red-300 rounded-xl p-3 mt-2">
            <p className="text-red-700 text-sm font-bold mb-1">⚠ Manuelle Prüfung erforderlich</p>
            <p className="text-red-600 text-xs mb-2">
              Diese Verkäufe konnten nicht automatisch übertragen werden (z. B. unbekannter QR-Code). Das Geld wurde bereits eingenommen – bitte manuell nachtragen und den Eintrag danach löschen.
            </p>
            <div className="space-y-2">
              {pendingReview.map(({ key, tx }) => (
                <div key={key} className="bg-white border border-red-200 rounded-lg p-2">
                  {tx.reviewReason && (
                    <p className="text-xs font-medium text-red-700 mb-1">Grund: {tx.reviewReason}</p>
                  )}
                  <div className="space-y-1 mb-2">
                    {tx.items.map((item, idx) => (
                      <div key={`${key}-${idx}`} className="flex items-center justify-between gap-2 text-sm">
                        <span className="text-gray-800 truncate">{item.title || '(ohne Titel)'}</span>
                        <span className="text-gray-500 text-xs font-mono truncate max-w-[40%]">{item.qrCode}</span>
                        <span className="font-semibold text-gray-800 flex-shrink-0">{fmt(item.salePrice)}</span>
                      </div>
                    ))}
                  </div>
                  <p className="text-xs text-red-500 mb-2">Manuell nachtragen und Eintrag löschen</p>
                  <button
                    onClick={() => handleDeletePendingReview(key)}
                    className="w-full px-3 py-1.5 bg-red-500 hover:bg-red-600 text-white text-xs font-medium rounded-lg transition-colors"
                  >
                    Eintrag löschen
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
