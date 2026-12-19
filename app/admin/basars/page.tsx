'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import Header from '../../components/Header';
import { getNavLinks, basarsAdminActiveKey, type NavUser } from '../../lib/navLinks';
import { fmt, fmtPercent } from '../../lib/money';
import BasarFormFields, { EMPTY_BASAR_FORM, type BasarFormState } from './BasarFormFields';
import { NEXT_STATUS, PREVIOUS_STATUS, STATUS_LABELS, transitionConfirmText, type BasarStatusValue } from '../../lib/basarStatus';

interface Basar {
  id: string;
  title: string;
  description?: string;
  eventDate: string;
  location?: string;
  maxSellers: number;
  maxArticlesPerSeller: number;
  maxArticlesPerEmployee?: number | null;
  commissionPercent: number;
  entryFee: number;
  status: 'DRAFT' | 'OPEN' | 'ACTIVE' | 'CLOSED';
  isArchived: boolean;
  /** Testbasar (app/lib/basarAccess.ts). Nicht optional: die Route liefert jedes Basar-Feld. */
  isTest: boolean;
  /** Nur **aktive** Teilnahmen (where in app/api/basars/route.ts). Nicht optional: die Route liefert es immer. */
  _count: { basarSellers: number };
}

const STATUS_COLORS: Record<string, string> = {
  DRAFT: 'bg-gray-100 text-gray-700',
  OPEN: 'bg-blue-100 text-blue-700',
  ACTIVE: 'bg-green-100 text-green-700',
  CLOSED: 'bg-red-100 text-red-700',
};
const NEXT_STATUS_LABEL: Record<string, string> = {
  DRAFT: '→ Öffnen', OPEN: '→ Aktivieren', ACTIVE: '→ Schließen',
};

export default function AdminBasarsPage() {
  const [basars, setBasars] = useState<Basar[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ text: string; kind: 'success' | 'error' } | null>(null);
  const [form, setForm] = useState<BasarFormState>(EMPTY_BASAR_FORM);
  // Nur im Anlegen-Dialog, nicht im gemeinsamen BasarFormFields: ein Testbasar wird nur beim
  // Anlegen festgelegt, nachträglich ist das Feld gesperrt (app/lib/basarPayload.ts).
  const [createAsTest, setCreateAsTest] = useState(false);
  // Default to admin nav until /api/me resolves – this page is admin-focused, but
  // /admin/basars/** is also reachable by cashiers (see middleware.ts), so a cashier's
  // nav must be corrected as soon as we know who's asking.
  const [navUser, setNavUser] = useState<NavUser | null>(null);

  useEffect(() => { loadBasars(); loadMe(); }, []);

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

  async function loadBasars() {
    setLoading(true);
    try {
      const res = await fetch('/api/basars');
      if (res.ok) {
        const data = await res.json();
        setBasars(data.basars);
      }
    } finally {
      setLoading(false);
    }
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await fetch('/api/basars', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...form, isTest: createAsTest }),
      });
      if (res.ok) {
        setMessage({ text: 'Basar erfolgreich angelegt', kind: 'success' });
        setShowForm(false);
        setForm(EMPTY_BASAR_FORM);
        setCreateAsTest(false);
        loadBasars();
      } else {
        const data = await res.json();
        setMessage({ text: data.error || 'Fehler beim Anlegen', kind: 'error' });
      }
    } finally {
      setSaving(false);
      setTimeout(() => setMessage(null), 4000);
    }
  }

  // Wie auf /admin/basars/[id]: Übergänge und Rückfrage aus app/lib/basarStatus.ts, Zielstatus
  // explizit, damit der Server genau den beschriebenen Schritt ausführt.
  async function changeStatus(basar: Basar, target: BasarStatusValue | null) {
    if (!target) return;
    if (!confirm(transitionConfirmText(basar.status, target, basar.title))) return;
    const res = await fetch(`/api/basars/${basar.id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: target }),
    });
    if (res.ok) loadBasars();
    else {
      const data = await res.json();
      setMessage({ text: data.error || 'Fehler', kind: 'error' });
      setTimeout(() => setMessage(null), 4000);
    }
  }

  async function handleArchive(basar: Basar) {
    if (!confirm(`"${basar.title}" archivieren? Der Basar verschwindet aus der Liste und ist nur noch im Archiv sichtbar.`)) return;
    const res = await fetch(`/api/basars/${basar.id}/archive`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ archived: true }),
    });
    if (res.ok) {
      setMessage({ text: `"${basar.title}" wurde archiviert`, kind: 'success' });
      loadBasars();
    } else {
      const data = await res.json();
      setMessage({ text: data.error || 'Fehler', kind: 'error' });
    }
    setTimeout(() => setMessage(null), 4000);
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <Header links={getNavLinks(navUser, basarsAdminActiveKey(navUser))} />
      <div className="max-w-5xl mx-auto p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
          <h1 className="text-2xl sm:text-3xl font-bold text-gray-800">Basare verwalten</h1>
          {navUser?.role === 'admin' && (
            <button
              onClick={() => setShowForm(!showForm)}
              className="px-4 py-2 bg-yellow-500 hover:bg-yellow-600 text-gray-900 font-semibold rounded-lg transition-colors"
            >
              {showForm ? 'Abbrechen' : '+ Neuer Basar'}
            </button>
          )}
        </div>

        {message && (
          <div className={`mb-4 px-4 py-3 rounded-lg font-medium ${message.kind === 'success' ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'}`}>
            {message.text}
          </div>
        )}

        {showForm && navUser?.role === 'admin' && (
          <div className="bg-white rounded-xl shadow-md p-6 mb-6">
            <h2 className="text-xl font-bold mb-4">Neuer Basar</h2>
            <form onSubmit={handleCreate} className="grid md:grid-cols-2 gap-4">
              <BasarFormFields form={form} setForm={setForm} />
              <label className="md:col-span-2 flex items-start gap-3 p-3 rounded-lg border border-purple-200 bg-purple-50 cursor-pointer">
                <input type="checkbox" checked={createAsTest} onChange={e => setCreateAsTest(e.target.checked)} className="mt-1 h-4 w-4 accent-purple-700" />
                <span className="text-sm text-gray-700">
                  <span className="font-semibold text-purple-800">Testbasar</span> – für niemanden sichtbar außer dir und den
                  Personen, die du danach einlädst. Nicht auf der Startseite, nicht in den Listen.
                  Lässt sich später nicht mehr ändern.
                </span>
              </label>
              <div className="md:col-span-2 flex justify-end gap-3">
                <button type="button" onClick={() => setShowForm(false)} className="px-4 py-2 text-gray-600 hover:bg-gray-100 rounded-lg transition-colors">Abbrechen</button>
                <button type="submit" disabled={saving} className="px-6 py-2 bg-yellow-500 hover:bg-yellow-600 text-gray-900 font-semibold rounded-lg transition-colors disabled:opacity-50">
                  {saving ? 'Speichern…' : 'Basar anlegen'}
                </button>
              </div>
            </form>
          </div>
        )}

        {loading ? (
          <div className="text-center py-12 text-gray-500">Laden…</div>
        ) : basars.length === 0 ? (
          <div className="text-center py-12 text-gray-400">Noch keine Basare angelegt.</div>
        ) : (
          <div className="space-y-4">
            {basars.map(basar => (
              <div key={basar.id} className="bg-white rounded-xl shadow-sm border border-gray-200 p-4 sm:p-5">
                {/* Auf dem Handy untereinander: nebeneinander drängen die Buttons den Titel
                    auf wenige Pixel zusammen und er ist nur noch abgeschnitten zu sehen. */}
                <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 sm:gap-4">
                  <div className="flex-1 min-w-0">
                    {/* Badge auf dem Handy über den Titel: nebeneinander bleiben von einem
                        Titel wie "Herbstbasar 2026 Neukirchen" nur ~210 px übrig, er wird
                        abgeschnitten. Untereinander darf er über die volle Breite umbrechen. */}
                    <div className="flex flex-col items-start sm:flex-row sm:items-center gap-1 sm:gap-3 mb-1 min-w-0">
                      <span className={`flex-shrink-0 px-2 py-0.5 rounded-full text-xs font-semibold ${STATUS_COLORS[basar.status]}`}>
                        {STATUS_LABELS[basar.status]}
                      </span>
                      {basar.isTest && (
                        <span className="flex-shrink-0 px-2 py-0.5 rounded-full text-xs font-bold bg-purple-100 text-purple-800">TEST</span>
                      )}
                      <h2 className="w-full sm:w-auto text-lg font-bold text-gray-800 break-words sm:truncate">{basar.title}</h2>
                    </div>
                    <p className="text-sm text-gray-500">
                      {new Date(basar.eventDate).toLocaleDateString('de-DE', { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' })}
                      {basar.location && ` · ${basar.location}`}
                    </p>
                    <p className="text-sm text-gray-500 mt-0.5">
                      {basar._count.basarSellers} Verkäufer · Max. {basar.maxArticlesPerSeller} Artikel{basar.maxArticlesPerEmployee != null && basar.maxArticlesPerEmployee !== basar.maxArticlesPerSeller ? ` (Mitarbeiter ${basar.maxArticlesPerEmployee})` : ''} · {fmtPercent(Number(basar.commissionPercent))} Provision · {fmt(Number(basar.entryFee))} Gebühr
                    </p>
                  </div>
                  {/* flex-1 nur auf dem Handy: dort teilen sich die Buttons die volle Breite
                      und bleiben mit py-2.5 auch als Tap-Ziel groß genug. */}
                  <div className="flex flex-wrap gap-2 sm:flex-shrink-0 sm:justify-end">
                    <Link href={`/admin/basars/${basar.id}`}
                      className="flex-1 sm:flex-none text-center whitespace-nowrap px-3 py-3 sm:py-1.5 bg-gray-100 hover:bg-gray-200 text-gray-700 text-sm font-medium rounded-lg transition-colors">
                      Details
                    </Link>
                    {basar.status === 'ACTIVE' && (
                      <Link href={`/admin/basars/${basar.id}/kasse`}
                        className="flex-1 sm:flex-none text-center whitespace-nowrap px-3 py-3 sm:py-1.5 bg-green-500 hover:bg-green-600 text-white text-sm font-medium rounded-lg transition-colors">
                        Kasse
                      </Link>
                    )}
                    {basar.status === 'CLOSED' && (
                      <Link href={`/admin/basars/${basar.id}/abrechnung`}
                        className="flex-1 sm:flex-none text-center whitespace-nowrap px-3 py-3 sm:py-1.5 bg-blue-500 hover:bg-blue-600 text-white text-sm font-medium rounded-lg transition-colors">
                        Abrechnung
                      </Link>
                    )}
                    {navUser?.role === 'admin' && PREVIOUS_STATUS[basar.status] && (
                      <button onClick={() => changeStatus(basar, PREVIOUS_STATUS[basar.status])}
                        className="flex-1 sm:flex-none text-center whitespace-nowrap px-3 py-3 sm:py-1.5 bg-white border border-gray-300 hover:bg-gray-50 text-gray-700 text-sm rounded-lg transition-colors">
                        ← zurück zu {STATUS_LABELS[PREVIOUS_STATUS[basar.status]!]}
                      </button>
                    )}
                    {navUser?.role === 'admin' && NEXT_STATUS_LABEL[basar.status] && (
                      <button onClick={() => changeStatus(basar, NEXT_STATUS[basar.status])}
                        className="flex-1 sm:flex-none text-center whitespace-nowrap px-3 py-3 sm:py-1.5 bg-yellow-500 hover:bg-yellow-600 text-gray-900 text-sm font-medium rounded-lg transition-colors">
                        {NEXT_STATUS_LABEL[basar.status]}
                      </button>
                    )}
                    {navUser?.role === 'admin' && basar.status === 'CLOSED' && (
                      <button onClick={() => handleArchive(basar)}
                        className="flex-1 sm:flex-none text-center whitespace-nowrap px-3 py-3 sm:py-1.5 bg-gray-200 hover:bg-gray-300 text-gray-600 text-sm font-medium rounded-lg transition-colors">
                        Archivieren
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
