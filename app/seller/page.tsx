'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import Header from '../components/Header';
import { getNavLinks } from '../lib/navLinks';
import { formatArticleLimit, maxArticlesFor } from '../lib/articleLimits';
import { fmt, fmtPercent } from '../lib/money';
import QRCode from 'qrcode';
import { activationNotice, formatWindow } from '../lib/basarWindows';
import { isDeregistrationLocked } from '../lib/basarStatus';
import { findPasswordProblem, MIN_PASSWORD_LENGTH } from '../lib/password';

interface Basar {
  id: string;
  title: string;
  eventDate: string;
  location?: string;
  maxArticlesPerSeller: number;
  maxArticlesPerEmployee?: number | null;
  commissionPercent: number;
  entryFee: number;
  status: 'DRAFT' | 'OPEN' | 'ACTIVE' | 'CLOSED';
  isArchived: boolean;
  /** Testbasar: nur für Eingeladene sichtbar (app/lib/basarAccess.ts). Die Route liefert es immer. */
  isTest: boolean;
  // Zwei getrennte Anmeldezeitraeume, je nach Rolle. GET /api/basars liefert sie schon
  // immer mit (include, kein select) – deklariert waren sie hier bisher nicht, deshalb
  // konnte die Karte den Knopf nicht vorab sperren.
  activationSellerStart?: string | null;
  activationSellerEnd?: string | null;
  activationEmployeeStart?: string | null;
  activationEmployeeEnd?: string | null;
  // Anlieferung/Abholung: GET /api/basars liefert sie wie die Anmeldefenster (include, kein
  // select) immer mit, als ISO-String oder null.
  deliveryStart: string | null;
  deliveryEnd: string | null;
  deliveryStart2: string | null;
  deliveryEnd2: string | null;
  pickupStart: string | null;
  pickupEnd: string | null;
  pickupStart2: string | null;
  pickupEnd2: string | null;
  // viaOrga: die Teilnahme kommt aus dem Orga-Kennzeichen, nicht aus einer eigenen
  // Aktivierung – dann gibt es nichts umzuschalten (app/lib/participation.ts).
  myParticipation: { isActive: boolean; activatedAt: string | null; viaOrga?: boolean } | null;
}

const STATUS_LABELS: Record<string, string> = {
  DRAFT: 'Vorbereitung', OPEN: 'Anmeldung offen', ACTIVE: 'Läuft', CLOSED: 'Beendet',
};
const STATUS_COLORS: Record<string, string> = {
  DRAFT: 'bg-gray-100 text-gray-600', OPEN: 'bg-blue-100 text-blue-700',
  ACTIVE: 'bg-green-100 text-green-700', CLOSED: 'bg-gray-100 text-gray-500',
};
const CTA_LABELS: Record<string, string> = {
  OPEN: 'Artikel anlegen', ACTIVE: 'Verkäufe ansehen', CLOSED: 'Abrechnung',
};

// ponytail: ein Link für alle Basare per env; Feld am Basar, sobald Gruppen je Basar gebraucht werden
const WHATSAPP_GROUP_URL = process.env.NEXT_PUBLIC_WHATSAPP_GROUP_URL;

export default function SellerPage() {
  const router = useRouter();
  const [sellerId, setSellerId] = useState('');
  const [sellerName, setSellerName] = useState('');
  const [isEmployee, setIsEmployee] = useState(false);
  const [isOrga, setIsOrga] = useState(false);
  const [isCashier, setIsCashier] = useState(false);
  const [loading, setLoading] = useState(true);
  const [basars, setBasars] = useState<Basar[]>([]);
  const [closedBasars, setClosedBasars] = useState<Basar[]>([]);
  // Fehlgeschlagene Abfrage zeigt einen Fehler, nicht "keine Basare verfügbar".
  const [basarsLoadFailed, setBasarsLoadFailed] = useState(false);
  const [togglingBasarId, setTogglingBasarId] = useState<string | null>(null);
  const [deactivateConfirm, setDeactivateConfirm] = useState<Basar | null>(null);
  const [activateConfirm, setActivateConfirm] = useState<Basar | null>(null);
  const [agbAccepted, setAgbAccepted] = useState(false);
  const [privacyAccepted, setPrivacyAccepted] = useState(false);
  const [message, setMessage] = useState('');
  const [showPasswordModal, setShowPasswordModal] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [passwordSuccess, setPasswordSuccess] = useState('');
  const [changingPassword, setChangingPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [roleConfirm, setRoleConfirm] = useState<null | 'promote' | 'demote'>(null);
  const [changingRole, setChangingRole] = useState(false);
  const [whatsappQr, setWhatsappQr] = useState('');

  useEffect(() => {
    if (!WHATSAPP_GROUP_URL) return;
    QRCode.toDataURL(WHATSAPP_GROUP_URL, { margin: 1 })
      .then(setWhatsappQr)
      .catch(err => console.error('SellerPage WhatsApp-QR error:', err));
  }, []);

  useEffect(() => {
    // Get sellerId from cookie
    const cookies = document.cookie.split(';');
    const sellerIdCookie = cookies.find(c => c.trim().startsWith('sellerId='));
    if (sellerIdCookie) {
      const id = sellerIdCookie.split('=')[1];
      setSellerId(id);
    } else {
      router.push('/login');
    }
  }, [router]);

  useEffect(() => {
    if (sellerId) {
      loadSellerInfo();
    }
  }, [sellerId]);

  async function loadSellerInfo() {
    try {
      const [meRes, basarsRes] = await Promise.all([
        fetch('/api/me'),
        fetch('/api/basars'),
      ]);
      if (meRes.ok) {
        const me = await meRes.json();
        if (me.role !== 'admin') {
          setSellerName(`${me.firstName} ${me.lastName}`);
          setIsEmployee(me.isEmployee || false);
          setIsOrga(me.isOrga || false);
          setIsCashier(me.isCashier || false);
        }
      }
      if (basarsRes.ok) {
        const data = await basarsRes.json();
        const all: Basar[] = (data.basars ?? []).filter((b: Basar) => !b.isArchived);
        // DRAFT ist für Verkäufer unsichtbar; CLOSED landet in "Vergangene Basare".
        setBasars(all.filter(b => b.status === 'OPEN' || b.status === 'ACTIVE'));
        setClosedBasars(all.filter(b => b.status === 'CLOSED'));
      } else {
        setBasarsLoadFailed(true);
      }
    } catch (error) {
      console.error('Error loading seller info:', error);
      setBasarsLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }

  async function toggleParticipation(basar: Basar) {
    if (togglingBasarId === basar.id) return;
    const isCurrentlyActive = basar.myParticipation?.isActive ?? false;

    // Abmelden → zuerst Bestätigung einholen
    if (isCurrentlyActive) {
      setDeactivateConfirm(basar);
      return;
    }

    // Anmelden → erst AGB und Datenschutz bestätigen lassen
    setAgbAccepted(false);
    setPrivacyAccepted(false);
    setActivateConfirm(basar);
  }

  async function confirmDeactivate() {
    const basar = deactivateConfirm;
    if (!basar) return;
    setDeactivateConfirm(null);
    await applyParticipationToggle(basar, false);
  }

  async function confirmActivate() {
    const basar = activateConfirm;
    if (!basar || !agbAccepted || !privacyAccepted) return;
    setActivateConfirm(null);
    await applyParticipationToggle(basar, true);
  }

  // Rollenwechsel in Selbstbedienung. Der Server stellt dabei das Token neu aus; hier
  // reicht es, isEmployee/isOrga nachzuziehen – Kopfzeile und Rollenkarte haengen daran.
  async function confirmRoleChange() {
    if (!roleConfirm || changingRole) return;
    const target = roleConfirm === 'promote';
    setChangingRole(true);
    try {
      const res = await fetch('/api/me/role', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isEmployee: target }),
      });
      const data = await res.json();
      if (res.ok) {
        setIsEmployee(data.isEmployee);
        setIsOrga(data.isOrga);
        setMessage(target
          ? 'Du bist jetzt Mitarbeiter. Der Mitarbeiterbereich steht oben in der Navigation.'
          : 'Du bist jetzt wieder Verkäufer.');
      } else {
        setMessage('Fehler: ' + (data.error || 'Rolle konnte nicht geändert werden'));
      }
    } catch {
      setMessage('Fehler: Rolle konnte nicht geändert werden');
    } finally {
      setTimeout(() => setMessage(''), 4000);
      setChangingRole(false);
      setRoleConfirm(null);
    }
  }

  async function applyParticipationToggle(basar: Basar, nextActive: boolean) {
    // Optimistic update — UI reagiert sofort
    setBasars(prev => prev.map(b =>
      b.id === basar.id
        ? { ...b, myParticipation: { isActive: nextActive, activatedAt: b.myParticipation?.activatedAt ?? null } }
        : b
    ));
    setTogglingBasarId(basar.id);

    try {
      const res = await fetch(`/api/basars/${basar.id}/participation`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        // acceptedTerms nur beim Anmelden – der Server verlangt es genau dort und
        // schreibt daraus den Zustimmungszeitpunkt.
        body: JSON.stringify({ isActive: nextActive, ...(nextActive ? { acceptedTerms: true } : {}) }),
      });

      const data = await res.json();
      if (res.ok) {
        setMessage(data.isActive ? `Teilnahme an "${basar.title}" aktiviert!` : `Teilnahme an "${basar.title}" beendet.`);
        setTimeout(() => setMessage(''), 3000);
      } else {
        setBasars(prev => prev.map(b =>
          b.id === basar.id ? { ...b, myParticipation: basar.myParticipation } : b
        ));
        setMessage('Fehler: ' + (data.error || 'Unbekannter Fehler'));
        setTimeout(() => setMessage(''), 5000);
      }
    } catch {
      setBasars(prev => prev.map(b =>
        b.id === basar.id ? { ...b, myParticipation: basar.myParticipation } : b
      ));
      setMessage('Fehler beim Aktualisieren der Teilnahme');
      setTimeout(() => setMessage(''), 5000);
    } finally {
      setTogglingBasarId(null);
    }
  }

  async function handlePasswordChange(e: React.FormEvent) {
    e.preventDefault();
    setPasswordError('');
    setPasswordSuccess('');

    // Validate passwords match
    if (newPassword !== confirmPassword) {
      setPasswordError('Die Passwörter stimmen nicht überein');
      return;
    }

    const passwordProblem = findPasswordProblem(newPassword);
    if (passwordProblem) {
      setPasswordError(passwordProblem);
      return;
    }

    setChangingPassword(true);

    try {
      const res = await fetch('/api/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // Keine sellerId: die Route nimmt sie aus der Anmeldung.
        body: JSON.stringify({ newPassword }),
      });

      const data = await res.json();

      if (res.ok) {
        setPasswordSuccess('Passwort erfolgreich geändert!');
        setNewPassword('');
        setConfirmPassword('');
        setTimeout(() => {
          setShowPasswordModal(false);
          setPasswordSuccess('');
        }, 2000);
      } else {
        setPasswordError(data.error || 'Fehler beim Ändern des Passworts');
      }
    } catch (error) {
      console.error('Error changing password:', error);
      setPasswordError('Ein Fehler ist aufgetreten');
    } finally {
      setChangingPassword(false);
    }
  }

  if (loading) {
    return <div className="p-8 text-center">Laden...</div>;
  }

  return (
    <div className="min-h-screen bg-gray-100">
      <Header
        links={getNavLinks({ role: isEmployee ? 'employee' : 'seller', isEmployee, isCashier }, 'verkaeufer')}
        sellerInfo={{ name: sellerName, sellerId: parseInt(sellerId, 10) }}
      />

      <main className="max-w-4xl mx-auto p-4 md:p-8">
        {message && (
          <div className={`mb-6 px-6 py-3 rounded-lg font-medium text-center animate-fade-in ${
            message.startsWith('Fehler') ? 'bg-red-100 text-red-800 border border-red-200' : 'bg-green-100 text-green-800 border border-green-200'
          }`}>
            {message}
          </div>
        )}

        {/* Teilnahme und Artikelerfassung liegen bewusst auf derselben Karte: vorher lagen
            sie auf zwei Seiten (/seller und /seller/basars), sodass für den normalen Ablauf
            "anmelden, dann Artikel anlegen" ein Tabwechsel nötig war. */}
        <div className="bg-white rounded-lg shadow-md p-6 mb-8">
          <h2 className="text-2xl font-bold mb-2 text-center text-gray-900">Meine Basare</h2>
          <p className="text-center text-gray-600 mb-6 text-sm">
            Melde dich für einen Basar an und lege dort deine Artikel an – inklusive Etiketten
            mit QR-Code und Übersicht deiner Verkäufe.
          </p>

          {basarsLoadFailed ? (
            <p className="text-center text-red-500 py-6">Basare konnten nicht geladen werden – bitte Seite neu laden.</p>
          ) : basars.length === 0 ? (
            <p className="text-center text-gray-400 py-6">
              {closedBasars.length > 0
                ? 'Aktuell ist kein Basar für eine Teilnahme geöffnet.'
                : 'Aktuell sind keine Basare verfügbar.'}
            </p>
          ) : (
            <div className="space-y-4">
              {basars.map(basar => {
                const isActive = basar.myParticipation?.isActive ?? false;
                const viaOrga = basar.myParticipation?.viaOrga ?? false;
                // Dieselbe Entscheidung wie serverseitig in PUT /api/basars/[id]/participation,
                // nur vorgezogen: der Knopf ist gesperrt, statt den Klick erst hinterher
                // abzulehnen. Abmelden sperrt der Status (isDeregistrationLocked), wie im Server.
                const notice = activationNotice(basar, isEmployee);
                const deregistrationLocked = isActive && isDeregistrationLocked(basar.status);
                const canToggle = !viaOrga && (isActive ? !deregistrationLocked : notice.canActivate);
                return (
                  <div key={basar.id} className="border border-gray-200 rounded-xl p-4">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className={`px-2 py-0.5 rounded-full text-xs font-semibold ${STATUS_COLORS[basar.status]}`}>
                        {STATUS_LABELS[basar.status]}
                      </span>
                      <span className="font-bold text-gray-900">{basar.title}{basar.isTest && <span className="ml-2 px-1.5 py-0.5 rounded text-xs font-bold bg-purple-100 text-purple-800">TEST</span>}</span>
                    </div>
                    <p className="text-sm text-gray-500 mt-1">
                      {new Date(basar.eventDate).toLocaleDateString('de-DE', { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' })}
                      {basar.location && ` · ${basar.location}`}
                    </p>
                    <p className="text-sm text-gray-500 mt-0.5">
                      Max. {formatArticleLimit(maxArticlesFor(basar, { isEmployee, isOrga }))} Artikel · {fmtPercent(Number(basar.commissionPercent))} Provision
                      {Number(basar.entryFee) > 0 && ` · ${fmt(Number(basar.entryFee))} Gebühr`}
                    </p>
                    <div className="flex flex-col sm:flex-row sm:items-center gap-3 mt-4">
                      {/* Beschriftung sagt den Stand *und* was ein Klick tut: "Teilnahme: AKTIV"
                          war nur der Stand – ein Knopf, der wie ein Statusschild aussieht, und im
                          gesperrten Fall ein totes „INAKTIV" ohne Handlungsangebot. Das Statuswort
                          bleibt (danach wird gefragt), der Klick steht jetzt dahinter. Die Farbe
                          trägt den Stand weiterhin mit (grün = aktiv). */}
                      <button
                        onClick={() => toggleParticipation(basar)}
                        disabled={viaOrga || togglingBasarId === basar.id || !canToggle}
                        title={viaOrga
                          ? 'Als Orga bist du in jedem Basar automatisch angemeldet.'
                          : deregistrationLocked ? 'Während und nach dem Basar ist kein Abmelden mehr möglich.'
                          : !canToggle ? notice.message ?? undefined : undefined}
                        className={`px-6 py-3 rounded-xl font-bold transition-colors shadow-sm disabled:opacity-50 disabled:cursor-not-allowed ${
                          isActive
                            ? 'bg-green-500 hover:bg-green-600 text-white'
                            : 'bg-gray-100 hover:bg-gray-200 text-gray-700 border border-gray-300'
                        }`}
                      >
                        {togglingBasarId === basar.id ? '…' : viaOrga ? 'Aktiv (Orga)' : deregistrationLocked ? '✓ Aktiv' : isActive ? '✓ Aktiv – abmelden' : 'Inaktiv – anmelden'}
                      </button>
                      {/* Auch für Nicht-Teilnehmer sichtbar – was ohne aktive Teilnahme
                          erlaubt ist, entscheidet die Detailseite, nicht diese Karte. */}
                      <Link
                        // Bei offener Anmeldung direkt zur einen Artikel-Oberfläche, mit diesem Basar als Ziel.
                        href={basar.status === 'OPEN' ? `/seller/articles?basar=${basar.id}` : `/seller/basars/${basar.id}`}
                        className="px-6 py-3 bg-yellow-500 hover:bg-yellow-600 text-gray-900 font-bold rounded-xl transition-colors shadow-sm text-center"
                      >
                        {CTA_LABELS[basar.status]} →
                      </Link>
                    </div>
                    {/* Der Termin steht auf der Karte, nicht erst in der Fehlermeldung nach
                        dem Klick. Für Orga ist er gegenstandslos – die Teilnahme kommt dort
                        nicht aus einer Aktivierung. */}
                    {!viaOrga && notice.message && (
                      <p className={`text-sm mt-2 ${notice.canActivate ? 'text-gray-500' : 'text-amber-700'}`}>
                        {notice.message}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {basars.map(basar => {
          const rubriken = [
            { titel: 'Anlieferung', zeilen: [formatWindow(basar.deliveryStart, basar.deliveryEnd), formatWindow(basar.deliveryStart2, basar.deliveryEnd2)] },
            { titel: 'Abholung', zeilen: [formatWindow(basar.pickupStart, basar.pickupEnd), formatWindow(basar.pickupStart2, basar.pickupEnd2)] },
          ]
            .map(r => ({ ...r, zeilen: r.zeilen.filter((z): z is string => z !== null) }))
            .filter(r => r.zeilen.length > 0);
          return (
            <div key={`infos-${basar.id}`} className="bg-white rounded-lg shadow-md p-6 mb-8">
              <h2 className="text-xl font-bold mb-4 text-gray-900">Wichtige Infos zu {basar.title}</h2>
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="bg-gray-50 rounded-lg p-3">
                  <h3 className="font-bold text-gray-900 mb-2">Termine</h3>
                  {rubriken.length === 0 ? (
                    <p className="text-sm text-gray-600">Die Zeiten stehen noch nicht fest.</p>
                  ) : rubriken.map(r => (
                    <div key={r.titel} className="mb-2 last:mb-0">
                      <p className="text-sm font-semibold text-gray-700">{r.titel}</p>
                      {r.zeilen.map(z => <p key={z} className="text-sm text-gray-600">{z}</p>)}
                    </div>
                  ))}
                </div>
                <div className="bg-gray-50 rounded-lg p-3">
                  <h3 className="font-bold text-gray-900 mb-2">So lieferst du an</h3>
                  <p className="text-sm font-semibold text-green-700">✓ Feste Kiste</p>
                  <p className="text-sm font-semibold text-red-700">✗ Keine Kartons</p>
                </div>
                {WHATSAPP_GROUP_URL && (
                  <div className="bg-gray-50 rounded-lg p-3">
                    <h3 className="font-bold text-gray-900 mb-2">WhatsApp-Gruppe</h3>
                    {whatsappQr && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={whatsappQr} width={96} height={96} alt="QR-Code zur WhatsApp-Gruppe" className="mb-2" />
                    )}
                    <a href={WHATSAPP_GROUP_URL} target="_blank" rel="noopener" className="text-sm font-semibold text-blue-700 underline">
                      Gruppe beitreten
                    </a>
                  </div>
                )}
              </div>
              <p className="text-sm text-gray-500 mt-4">
                Fragen? Die Hilfe findest du über die Sprechblase unten rechts.
              </p>
            </div>
          );
        })}

        {/* Eigener Artikelbestand – unabhängig davon, ob gerade ein Basar offen ist. */}
        <Link
          href="/seller/articles"
          className="flex items-center justify-between gap-4 bg-white rounded-lg shadow-md p-5 mb-8 hover:bg-yellow-50 transition-colors"
        >
          <div>
            <h2 className="text-xl font-bold text-gray-900">📦 Meine Artikel</h2>
            <p className="text-sm text-gray-600 mt-1">
              Artikel jederzeit anlegen, bearbeiten, mit Tags (z. B. Sommer/Winter) ordnen und in einen offenen Basar übernehmen.
            </p>
          </div>
          <span className="text-yellow-600 font-bold text-xl">→</span>
        </Link>

        {closedBasars.length > 0 && (
          <div className="mb-8">
            <h2 className="text-base font-semibold text-gray-500 mb-3">Vergangene Basare</h2>
            <div className="space-y-3">
              {closedBasars.map(basar => (
                <div key={basar.id} className="bg-white rounded-xl border border-gray-200 p-4 opacity-80">
                  <div className="flex items-center justify-between gap-4">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-0.5">
                        <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-gray-100 text-gray-500">
                          {STATUS_LABELS.CLOSED}
                        </span>
                        <h3 className="text-sm font-bold text-gray-600 truncate">{basar.title}{basar.isTest && <span className="ml-2 px-1.5 py-0.5 rounded text-xs font-bold bg-purple-100 text-purple-800">TEST</span>}</h3>
                      </div>
                      <p className="text-xs text-gray-400">
                        {new Date(basar.eventDate).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' })}
                        {basar.location && ` · ${basar.location}`}
                      </p>
                    </div>
                    <Link
                      href={`/seller/basars/${basar.id}`}
                      className="flex-shrink-0 px-3 py-1.5 bg-gray-100 hover:bg-gray-200 text-gray-600 text-sm font-medium rounded-lg transition-colors"
                    >
                      {CTA_LABELS.CLOSED}
                    </Link>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Rollenwechsel in Selbstbedienung. Bis zum 12.09.2026 konnte das nur der Admin –
            im Hilfe-Protokoll stellte am 07.09. eine Person binnen zwei Minuten vier Fragen
            danach und bekam den Registrierungsweg genannt, der bei bestehendem Konto gar
            nicht funktioniert (Seller.email ist @unique). Deshalb steht es jetzt hier. */}
        <div className="bg-white rounded-lg shadow-md p-6 mb-8">
          <h2 className="text-2xl font-bold mb-2 text-gray-900">Meine Rolle</h2>
          {isEmployee ? (
            <>
              <p className="text-gray-700 mb-3">
                Du bist <strong>Mitarbeiter</strong> und hilfst beim Basar mit. Wenn du nur noch
                verkaufen möchtest, kannst du die Rolle wieder abgeben. Das passiert dann:
              </p>
              <ul className="text-sm text-gray-600 space-y-1 mb-4 list-disc list-inside">
                <li>Der <strong>Mitarbeiterbereich</strong> verschwindet – keine Schichten und kein Kuchen mehr.</li>
                <li><strong>Schon eingetragene Schichten und Kuchen bleiben bestehen.</strong> Willst du sie abgeben, trag dich vorher im Mitarbeiterbereich aus.</li>
                <li>Artikel, Verkäufernummer und Abrechnungen bleiben unverändert.</li>
              </ul>
              <button
                onClick={() => setRoleConfirm('demote')}
                className="bg-amber-600 hover:bg-amber-700 text-white px-6 py-3 rounded-lg font-medium transition-colors"
              >
                Mitarbeiter-Rolle abgeben
              </button>
            </>
          ) : (
            <>
              <p className="text-gray-700 mb-3">
                Du bist <strong>Verkäufer</strong>. Wenn du beim Basar mithelfen möchtest, kannst du
                dich selbst zum <strong>Mitarbeiter</strong> machen. Das passiert dann:
              </p>
              <ul className="text-sm text-gray-600 space-y-1 mb-4 list-disc list-inside">
                <li>Du bekommst den <strong>Mitarbeiterbereich</strong>: dort trägst du dich für Schichten ein und meldest deinen Kuchen an.</li>
                <li>Am Verkaufen ändert sich nichts: Verkäufernummer, Artikel und Abrechnung bleiben, wie sie sind.</li>
                <li>Du kannst die Rolle jederzeit wieder abgeben.</li>
              </ul>
              <button
                onClick={() => setRoleConfirm('promote')}
                className="bg-green-600 hover:bg-green-700 text-white px-6 py-3 rounded-lg font-medium transition-colors"
              >
                Mitarbeiter werden
              </button>
            </>
          )}
        </div>

        {/* Rollenwechsel-Bestätigung */}
        {roleConfirm && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
            <div role="dialog" aria-modal="true" className="bg-white rounded-2xl shadow-xl max-w-md w-full p-6">
              <div className="flex items-start gap-3 mb-4">
                <div className={`flex-shrink-0 w-10 h-10 rounded-full flex items-center justify-center ${roleConfirm === 'promote' ? 'bg-green-100' : 'bg-amber-100'}`}>
                  <svg className={`w-5 h-5 ${roleConfirm === 'promote' ? 'text-green-600' : 'text-amber-600'}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4.354a4 4 0 110 5.292M15 21H3v-1a6 6 0 0112 0v1zm0 0h6v-1a6 6 0 00-9-5.197M13 7a4 4 0 11-8 0 4 4 0 018 0z" />
                  </svg>
                </div>
                <div>
                  <h3 className="text-lg font-bold text-gray-900">
                    {roleConfirm === 'promote' ? 'Mitarbeiter werden?' : 'Mitarbeiter-Rolle abgeben?'}
                  </h3>
                  <p className="text-sm text-gray-500 mt-0.5">{sellerName}{sellerId && ` · Nr. ${sellerId}`}</p>
                </div>
              </div>

              <p className="text-sm text-gray-600 mb-4">
                {roleConfirm === 'promote'
                  ? 'Danach steht dir der Mitarbeiterbereich offen und du kannst dich für Schichten und Kuchen eintragen.'
                  : 'Danach verschwindet der Mitarbeiterbereich. Bereits eingetragene Schichten und Kuchen bleiben bestehen – trag dich vorher dort aus, wenn du sie abgeben möchtest.'}
              </p>

              <p className="text-sm text-gray-500 mb-5">Du kannst das jederzeit wieder ändern.</p>

              <div className="flex gap-3 justify-end">
                <button
                  onClick={() => setRoleConfirm(null)}
                  disabled={changingRole}
                  className="px-4 py-2 text-gray-700 hover:bg-gray-100 rounded-lg transition-colors font-medium disabled:opacity-50"
                >
                  Abbrechen
                </button>
                <button
                  onClick={confirmRoleChange}
                  disabled={changingRole}
                  className={`px-4 py-2 text-white font-semibold rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${roleConfirm === 'promote' ? 'bg-green-600 hover:bg-green-700' : 'bg-amber-600 hover:bg-amber-700'}`}
                >
                  {changingRole ? '…' : roleConfirm === 'promote' ? 'Mitarbeiter werden' : 'Rolle abgeben'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Password Change Section */}
        <div className="bg-white rounded-lg shadow-md p-6">
          <h2 className="text-2xl font-bold mb-4 text-gray-900">Sicherheit</h2>
          <p className="text-gray-900 mb-4">Ändern Sie hier Ihr Passwort</p>
          <button
            onClick={() => setShowPasswordModal(true)}
            className="bg-blue-600 hover:bg-blue-700 text-white px-6 py-3 rounded-lg font-medium transition-colors"
          >
            Passwort ändern
          </button>
        </div>

        {/* Password Change Modal */}
        {showPasswordModal && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
            <div role="dialog" aria-modal="true" className="bg-white rounded-lg shadow-xl max-w-md w-full p-6">
              <h3 className="text-xl font-bold mb-4 text-gray-900">Passwort ändern</h3>
              
              {passwordError && (
                <div className="mb-4 p-3 bg-red-100 text-red-800 rounded-lg text-sm">
                  {passwordError}
                </div>
              )}
              
              {passwordSuccess && (
                <div className="mb-4 p-3 bg-green-100 text-green-800 rounded-lg text-sm">
                  {passwordSuccess}
                </div>
              )}

              <form onSubmit={handlePasswordChange}>
                <div className="space-y-4">
                  <div>
                    <label htmlFor="new-password" className="block text-sm font-medium text-gray-900 mb-1">
                      Neues Passwort
                    </label>
                    <div className="relative">
                      <input
                        id="new-password"
                        type={showNewPassword ? "text" : "password"}
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        className="w-full px-3 py-2 pr-10 border border-gray-300 text-gray-900 rounded-lg focus:ring-2 focus:ring-yellow-500 focus:border-transparent"
                        required
                        minLength={MIN_PASSWORD_LENGTH}
                        disabled={changingPassword}
                        autoFocus
                      />
                      <button
                        type="button"
                        onClick={() => setShowNewPassword(!showNewPassword)}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-500 hover:text-gray-700 focus:outline-none"
                        aria-label={showNewPassword ? "Passwort verbergen" : "Passwort anzeigen"}
                        disabled={changingPassword}
                      >
                        {showNewPassword ? (
                          <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-5 h-5">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M3.98 8.223A10.477 10.477 0 001.934 12C3.226 16.338 7.244 19.5 12 19.5c.993 0 1.953-.138 2.863-.395M6.228 6.228A10.45 10.45 0 0112 4.5c4.756 0 8.773 3.162 10.065 7.498a10.523 10.523 0 01-4.293 5.774M6.228 6.228L3 3m3.228 3.228l3.65 3.65m7.894 7.894L21 21m-3.228-3.228l-3.65-3.65m0 0a3 3 0 10-4.243-4.243m4.242 4.242L9.88 9.88" />
                          </svg>
                        ) : (
                          <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-5 h-5">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178z" />
                            <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                          </svg>
                        )}
                      </button>
                    </div>
                    <p className="mt-1 text-xs text-gray-500">Mindestens {MIN_PASSWORD_LENGTH} Zeichen</p>
                  </div>

                  <div>
                    <label htmlFor="confirm-password" className="block text-sm font-medium text-gray-900 mb-1">
                      Passwort bestätigen
                    </label>
                    <div className="relative">
                      <input
                        id="confirm-password"
                        type={showConfirmPassword ? "text" : "password"}
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        className="w-full px-3 py-2 pr-10 border border-gray-300 text-gray-900 rounded-lg focus:ring-2 focus:ring-yellow-500 focus:border-transparent"
                        required
                        disabled={changingPassword}
                      />
                      <button
                        type="button"
                        onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-500 hover:text-gray-700 focus:outline-none"
                        aria-label={showConfirmPassword ? "Passwort verbergen" : "Passwort anzeigen"}
                        disabled={changingPassword}
                      >
                        {showConfirmPassword ? (
                          <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-5 h-5">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M3.98 8.223A10.477 10.477 0 001.934 12C3.226 16.338 7.244 19.5 12 19.5c.993 0 1.953-.138 2.863-.395M6.228 6.228A10.45 10.45 0 0112 4.5c4.756 0 8.773 3.162 10.065 7.498a10.523 10.523 0 01-4.293 5.774M6.228 6.228L3 3m3.228 3.228l3.65 3.65m7.894 7.894L21 21m-3.228-3.228l-3.65-3.65m0 0a3 3 0 10-4.243-4.243m4.242 4.242L9.88 9.88" />
                          </svg>
                        ) : (
                          <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-5 h-5">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178z" />
                            <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                          </svg>
                        )}
                      </button>
                    </div>
                  </div>
                </div>

                <div className="flex justify-end gap-3 mt-6">
                  <button
                    type="button"
                    onClick={() => {
                      setShowPasswordModal(false);
                      setNewPassword('');
                      setConfirmPassword('');
                      setPasswordError('');
                      setPasswordSuccess('');
                    }}
                    className="px-4 py-2 text-gray-900 hover:bg-gray-100 rounded-lg transition-colors"
                    disabled={changingPassword}
                  >
                    Abbrechen
                  </button>
                  <button
                    type="submit"
                    className="px-4 py-2 bg-yellow-500 hover:bg-yellow-600 text-black font-semibold rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                    disabled={changingPassword}
                  >
                    {changingPassword ? 'Wird geändert...' : 'Passwort ändern'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* Anmelde-Bestätigung: AGB und Datenschutz */}
        {activateConfirm && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
            <div role="dialog" aria-modal="true" className="bg-white rounded-2xl shadow-xl max-w-md w-full p-6">
              <div className="flex items-start gap-3 mb-4">
                <div className="flex-shrink-0 w-10 h-10 rounded-full bg-green-100 flex items-center justify-center">
                  <svg className="w-5 h-5 text-green-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                </div>
                <div>
                  <h3 className="text-lg font-bold text-gray-900">Am Basar teilnehmen</h3>
                  <p className="text-sm text-gray-500 mt-0.5">{activateConfirm.title}</p>
                </div>
              </div>

              <p className="text-sm text-gray-600 mb-4">
                Für die Teilnahme benötigen wir deine Zustimmung:
              </p>

              <div className="space-y-3 mb-5">
                <label className="flex items-start gap-3 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={agbAccepted}
                    onChange={(e) => setAgbAccepted(e.target.checked)}
                    className="mt-0.5 w-5 h-5 flex-shrink-0 accent-green-600"
                  />
                  <span className="text-sm text-gray-700">
                    Ich akzeptiere die{' '}
                    <Link href="/agb" prefetch={false} target="_blank" className="text-blue-600 hover:underline font-medium">
                      Allgemeinen Geschäftsbedingungen (AGB)
                    </Link>
                    .
                  </span>
                </label>

                <label className="flex items-start gap-3 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={privacyAccepted}
                    onChange={(e) => setPrivacyAccepted(e.target.checked)}
                    className="mt-0.5 w-5 h-5 flex-shrink-0 accent-green-600"
                  />
                  <span className="text-sm text-gray-700">
                    Ich habe die{' '}
                    <Link href="/datenschutz" prefetch={false} target="_blank" className="text-blue-600 hover:underline font-medium">
                      Datenschutzerklärung
                    </Link>
                    {' '}gelesen und stimme der Verarbeitung meiner Daten zu.
                  </span>
                </label>
              </div>

              <div className="flex gap-3 justify-end">
                <button
                  onClick={() => setActivateConfirm(null)}
                  className="px-4 py-2 text-gray-700 hover:bg-gray-100 rounded-lg transition-colors font-medium"
                >
                  Abbrechen
                </button>
                <button
                  onClick={confirmActivate}
                  disabled={!agbAccepted || !privacyAccepted}
                  className="px-4 py-2 bg-green-600 hover:bg-green-700 text-white font-semibold rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Teilnahme aktivieren
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Abmelde-Bestätigung */}
        {deactivateConfirm && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
            <div role="dialog" aria-modal="true" className="bg-white rounded-2xl shadow-xl max-w-md w-full p-6">
              <div className="flex items-start gap-3 mb-4">
                <div className="flex-shrink-0 w-10 h-10 rounded-full bg-red-100 flex items-center justify-center">
                  <svg className="w-5 h-5 text-red-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
                  </svg>
                </div>
                <div>
                  <h3 className="text-lg font-bold text-gray-900">Von Basar abmelden?</h3>
                  <p className="text-sm text-gray-500 mt-0.5">{deactivateConfirm.title}</p>
                </div>
              </div>

              <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 mb-5 space-y-2 text-sm text-amber-900">
                <p className="font-semibold">Das hat folgende Konsequenzen:</p>
                <ul className="space-y-1 list-disc list-inside">
                  <li>Du wirst aus der Teilnehmerliste entfernt</li>
                  <li>Dein Platz wird sofort freigegeben</li>
                  <li>Du kannst keine Artikel mehr verkaufen</li>
                  <li>Du kannst keine Kiste mehr anliefern</li>
                  <li>Deine Artikel bleiben gespeichert</li>
                  <li>Eine erneute Anmeldung ist möglich, solange noch Plätze frei sind</li>
                </ul>
              </div>

              <div className="flex gap-3 justify-end">
                <button
                  onClick={() => setDeactivateConfirm(null)}
                  className="px-4 py-2 text-gray-700 hover:bg-gray-100 rounded-lg transition-colors font-medium"
                >
                  Abbrechen
                </button>
                <button
                  onClick={confirmDeactivate}
                  className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white font-semibold rounded-lg transition-colors"
                >
                  Ja, abmelden
                </button>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
