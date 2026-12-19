'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import Header from '../components/Header';
import { dateForWeekday, pickDefaultBasarId } from '../lib/basarWindows';
import { getNavLinks } from '../lib/navLinks';

interface Task {
  id: string;
  title: string;
  day: string;
  capacity: number;
  /** Pflichtfeld: GET /api/tasks liefert dem Admin alle Anmeldungen des Basars mit Namen. */
  signups: {
    seller: {
      firstName: string;
      lastName: string;
      email: string;
    };
  }[];
}

interface Cake {
  id: string;
  cakeName: string;
  sellerId: number;
  /** Pflichtfeld: GET /api/cakes wählt die Person für Admins immer mit aus. */
  seller: {
    firstName: string;
    lastName: string;
    email: string;
  };
}

interface Basar {
  id: string;
  title: string;
  status: 'DRAFT' | 'OPEN' | 'ACTIVE' | 'CLOSED';
  isArchived: boolean;
  dateFriday?: string | null;
  dateSaturday?: string | null;
  dateSunday?: string | null;
}

const STATUS_LABELS: Record<string, string> = {
  DRAFT: 'Vorbereitung', OPEN: 'Anmeldung offen', ACTIVE: 'Läuft', CLOSED: 'Beendet',
};

const dayOrder = ['Freitag', 'Samstag', 'Sonntag'];

export default function AdminPage() {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [cakes, setCakes] = useState<Cake[]>([]);
  const [basars, setBasars] = useState<Basar[]>([]);
  const [helferlisteBasarId, setHelferlisteBasarId] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Zwei Schritte, weil Helferliste und Kuchen basarabhaengig sind: erst die Basare laden und
  // einen Basar waehlen, dann dessen Anmeldungen.
  useEffect(() => {
    const fetchData = async () => {
      try {
        const basarsRes = await fetch('/api/basars');

        if (!basarsRes.ok) throw new Error('Failed to fetch data');

        const basarsData = await basarsRes.json();
        const relevant: Basar[] = (basarsData.basars ?? []).filter((b: Basar) => !b.isArchived && b.status !== 'DRAFT');
        setBasars(relevant);
        const defaultId = pickDefaultBasarId(relevant);
        setHelferlisteBasarId(defaultId);
        if (!defaultId) setLoading(false);
      } catch {
        setError('Fehler beim Laden der Daten');
        setLoading(false);
      }
    };

    fetchData();
  }, []);

  useEffect(() => {
    if (!helferlisteBasarId) return;
    const q = `?basarId=${encodeURIComponent(helferlisteBasarId)}`;
    const fetchHelferliste = async () => {
      try {
        setLoading(true);
        const [tasksRes, cakesRes] = await Promise.all([
          fetch(`/api/tasks${q}`),
          fetch(`/api/cakes${q}`),
        ]);

        if (!tasksRes.ok || !cakesRes.ok) throw new Error('Failed to fetch data');

        setTasks(await tasksRes.json());
        setCakes(await cakesRes.json());
      } catch {
        setError('Fehler beim Laden der Daten');
      } finally {
        setLoading(false);
      }
    };

    fetchHelferliste();
  }, [helferlisteBasarId]);

  // Group tasks by day
  const groupedTasks: { [key: string]: Task[] } = {
    'Freitag': [],
    'Samstag': [],
    'Sonntag': [],
  };

  tasks.forEach((task) => {
    if (groupedTasks[task.day]) {
      groupedTasks[task.day].push(task);
    }
  });

  // Header auch beim Laden und im Fehlerfall: als installierte App gibt es sonst keine Navigation.
  if (loading) {
    return (
      <div className="min-h-screen bg-gray-100">
        <Header links={getNavLinks({ role: 'admin' }, 'basarliste')} />
        <div className="text-center py-20 text-xl">Lädt...</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-screen bg-gray-100">
        <Header links={getNavLinks({ role: 'admin' }, 'basarliste')} />
        <div className="text-center py-20 text-xl text-red-600">{error}</div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-100">
      <Header links={getNavLinks({ role: 'admin' }, 'basarliste')} />

      {/* Main Content */}
      <div className="max-w-6xl mx-auto p-8">
        {/* Basare Card */}
        <div className="mb-8 bg-yellow-50 border border-yellow-200 rounded-lg shadow-sm p-6 flex flex-col md:flex-row items-center justify-between gap-4">
          <div>
            <h2 className="text-xl font-bold text-gray-800">Basare verwalten</h2>
            <p className="text-gray-600 mt-1 text-sm">
              Basare anlegen, Artikel-Kasse betreiben, Abrechnungen erstellen.
            </p>
          </div>
          <Link
            href="/admin/basars"
            className="flex-shrink-0 px-6 py-3 bg-yellow-500 hover:bg-yellow-600 text-gray-900 font-bold rounded-xl transition-colors shadow-sm"
          >
            Zu den Basaren →
          </Link>
        </div>

        {/* Hilfe-Assistent Card */}
        <div className="mb-8 bg-yellow-50 border border-yellow-200 rounded-lg shadow-sm p-6 flex flex-col md:flex-row items-center justify-between gap-4">
          <div>
            <h2 className="text-xl font-bold text-gray-800">Hilfe-Assistent auswerten</h2>
            <p className="text-gray-600 mt-1 text-sm">
              Gestellte Fragen, unbeantwortete Fälle und Bewertungen einsehen.
            </p>
          </div>
          <a
            href="/admin/hilfe"
            className="flex-shrink-0 px-6 py-3 bg-yellow-500 hover:bg-yellow-600 text-gray-900 font-bold rounded-xl transition-colors shadow-sm"
          >
            Zur Auswertung →
          </a>
        </div>

        {/* Sicherung Card */}
        <div className="mb-8 bg-yellow-50 border border-yellow-200 rounded-lg shadow-sm p-6 flex flex-col md:flex-row items-center justify-between gap-4">
          <div>
            <h2 className="text-xl font-bold text-gray-800">Datensicherung herunterladen</h2>
            <p className="text-gray-600 mt-1 text-sm">
              Kopie aller Daten als JSON-Datei – Verkäufer, Artikel, Verkäufe, Abrechnungen.
              Am besten vor und nach jedem Basartag.
            </p>
            <p className="text-gray-500 mt-1 text-xs">
              Die Datei enthält personenbezogene Daten und Zugangs-Hashes. Bitte nicht
              weitergeben und nicht in einer Cloud ablegen.
            </p>
          </div>
          {/*
            target="_blank" wie bei den PDF-Links: als PWA im Standalone-Modus gibt es
            keinen Zurück-Knopf, und dieses eine Fenster zum Download zu navigieren würde
            den Admin aus der App werfen (siehe CLAUDE.md, PDF-Regel 7).
          */}
          <a
            href="/api/admin/backup"
            target="_blank"
            rel="noopener"
            className="flex-shrink-0 px-6 py-3 bg-yellow-500 hover:bg-yellow-600 text-gray-900 font-bold rounded-xl transition-colors shadow-sm"
          >
            Sicherung laden →
          </a>
        </div>

        {/* Helferliste */}
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <h2 className="text-2xl font-bold text-gray-800">Helferliste (Admin)</h2>
          {/* Ohne Breitenbegrenzung richtet sich ein select nach seiner längsten Option –
              "Herbstbasar 2026 Neukirchen (Geschlossen)" macht daraus 388 px, die auf dem
              Handy 146 px über den rechten Rand hinausragen. */}
          {basars.length > 1 && (
            <label className="w-full sm:w-auto min-w-0 text-sm text-gray-600 flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-2">
              <span className="flex-shrink-0">Helferliste für:</span>
              <select
                value={helferlisteBasarId}
                onChange={(e) => setHelferlisteBasarId(e.target.value)}
                className="w-full sm:w-auto sm:max-w-xs min-w-0 truncate border border-gray-300 rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-yellow-500"
              >
                {basars.map(b => (
                  <option key={b.id} value={b.id}>{b.title} ({STATUS_LABELS[b.status]})</option>
                ))}
              </select>
            </label>
          )}
        </div>

        <div className="space-y-8 mb-12">
          {dayOrder.map((day) => {
            const dayTasks = groupedTasks[day] || [];
            const helferlisteBasar = basars.find(b => b.id === helferlisteBasarId);
            const dateValue = helferlisteBasar ? dateForWeekday(helferlisteBasar, day) : null;
            const formattedDate = dateValue
              ? dateValue.toLocaleDateString('de-DE', {
                  day: '2-digit',
                  month: '2-digit',
                  year: 'numeric',
                  timeZone: 'Europe/Berlin',
                })
              : '';
            
            return (
              <div key={day}>
                <h3 className="text-3xl font-extrabold text-teal-700 mb-6">
                  {day}
                  {formattedDate && <span className="text-2xl font-normal text-gray-600 ml-3">({formattedDate})</span>}
                </h3>
                <div className="grid md:grid-cols-2 gap-6">
                  {dayTasks.length > 0 ? (
                    dayTasks.map((task) => {
                      const { signups } = task;
                      return (
                        <div key={task.id} data-task-title={task.title} className="bg-white/90 backdrop-blur-sm rounded-lg shadow-lg p-5">
                          <div className="flex items-center justify-between">
                            <h4 className="text-lg font-semibold">{task.title}</h4>
                            <span className="text-base text-gray-600">
                              {signups.length} / {task.capacity}
                            </span>
                          </div>
                          <div className="mt-3 text-base">
                            <ul className="list-disc ml-5 text-gray-900">
                              {signups.map((signup, idx) => (
                                <li key={idx} className="mb-1">
                                  {signup.seller.firstName} {signup.seller.lastName}
                                </li>
                              ))}
                            </ul>
                          </div>
                        </div>
                      );
                    })
                  ) : (
                    <p className="text-gray-500">Keine Aufgaben für diesen Tag.</p>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        <hr className="my-10 border-gray-300" />

        {/* Kuchenliste */}
        <h2 className="text-2xl font-bold text-gray-800 mb-4">Kuchenliste (Admin)</h2>
        <p className="text-sm text-gray-600 mb-3">Admins sehen Kuchen inkl. Person.</p>
        <div className="bg-white/90 backdrop-blur-sm rounded-lg shadow-lg p-6">
          <ul className="list-disc ml-6 text-lg text-gray-900">
            {cakes.length > 0 ? (
              cakes.map((cake) => (
                <li key={cake.id} className="mb-1">
                  <span className="font-medium">{cake.cakeName}</span> –{' '}
                  {cake.seller.firstName} {cake.seller.lastName}
                </li>
              ))
            ) : (
              <li className="text-gray-500">Noch keine Einträge</li>
            )}
          </ul>
        </div>
      </div>
    </div>
  );
}
