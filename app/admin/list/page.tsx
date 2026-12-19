'use client';

import { useState, useEffect } from 'react';
import Header from '../../components/Header';
import { pickDefaultBasarId } from '../../lib/basarWindows';
import { getNavLinks } from '../../lib/navLinks';
import { consentSummary } from '../../lib/legalDocs';
import {
  SELLER_EXPORT_COLUMNS,
  activityStatus,
  buildSellerExportRows,
  excelSheetName,
  sellerExportFileName,
  type SellerExportRow,
} from '../../lib/sellerExport';

interface Seller {
  sellerId: number;
  // Teilnahme am unten gewählten Basar (via ?basarId= an /api/sellers). Ersetzt
  // das frühere globale Seller.sellerStatusActive.
  participation?: {
    isActive: boolean;
    // true = die Teilnahme kommt aus dem Orga-Kennzeichen, nicht aus einer Aktivierung.
    viaOrga?: boolean;
    activatedAt: string | null;
    // Nachweis der Zustimmung zu AGB und Datenschutzerklärung. null = keine dokumentierte
    // Zustimmung (Altbestand oder vom Admin stellvertretend aktiviert).
    termsAcceptedAt?: string | null;
    termsVersion?: string | null;
    privacyVersion?: string | null;
  } | null;
  firstName: string;
  lastName: string;
  email: string;
  isEmployee: boolean;
  isCashier: boolean;
  // Zusatzkennzeichen für Mitarbeiter, nur vom Admin setzbar: gilt in jedem Basar als
  // teilnehmend und hat kein Artikellimit (app/lib/participation.ts, app/lib/articleLimits.ts).
  isOrga: boolean;
  createdAt: string;
  _count?: { taskSignups: number; cakes: number };
}

interface Basar {
  id: string;
  title: string;
  status: 'DRAFT' | 'OPEN' | 'ACTIVE' | 'CLOSED';
  isArchived: boolean;
}

const STATUS_LABELS: Record<string, string> = {
  DRAFT: 'Vorbereitung', OPEN: 'Anmeldung offen', ACTIVE: 'Läuft', CLOSED: 'Beendet',
};

// /api/sellers is cursor-paginated (admin-only, up to 500 rows per page) and no longer embeds
// qrCode/barcode blobs or full taskSignups/cakes arrays. Loop pages to reassemble the full
// list for this table's client-side sort/filter/search UI.
async function fetchAllSellers(basarId: string): Promise<Seller[]> {
  const all: Seller[] = [];
  let cursor: number | null = null;
  do {
    const qs = new URLSearchParams({ limit: '500' });
    if (cursor !== null) qs.set('cursor', String(cursor));
    if (basarId) qs.set('basarId', basarId);
    const res = await fetch(`/api/sellers?${qs.toString()}`);
    if (!res.ok) throw new Error('Failed to fetch sellers');
    const data = await res.json();
    all.push(...(data.sellers ?? []));
    cursor = data.nextCursor;
  } while (cursor !== null);
  return all;
}

export default function AdminListPage() {
  const [sellers, setSellers] = useState<Seller[]>([]);
  const [basars, setBasars] = useState<Basar[]>([]);
  const [selectedBasarId, setSelectedBasarId] = useState<string>('');
  const [filter, setFilter] = useState<'all' | 'seller' | 'employee'>('all');
  const [activeFilter, setActiveFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [sellerStatusFilter, setSellerStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [sortField, setSortField] = useState<keyof Seller | 'active' | 'sellerStatusActive' | null>(null);
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('asc');
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [message, setMessage] = useState('');
  const [showResetConfirm1, setShowResetConfirm1] = useState(false);
  const [showResetConfirm2, setShowResetConfirm2] = useState(false);
  const [resetPasswordSellerId, setResetPasswordSellerId] = useState<number | null>(null);
  // Bestätigen-Knöpfe sperren, solange die Anfrage läuft: ein Doppelklick sendete sonst zweimal.
  const [resetPasswordLoading, setResetPasswordLoading] = useState(false);
  const [deleteUserLoading, setDeleteUserLoading] = useState(false);
  const [globalResetLoading, setGlobalResetLoading] = useState(false);
  // QR-Code als Bild im Dialog: eine data:-URL im neuen Tab blockieren Chrome und Safari.
  const [qrDialog, setQrDialog] = useState<{ sellerId: number; imageDataUrl: string } | null>(null);
  const [deactivateSeller, setDeactivateSeller] = useState<Seller | null>(null);
  const [showCreateUserModal, setShowCreateUserModal] = useState(false);
  const [newUserData, setNewUserData] = useState({
    email: '',
    firstName: '',
    lastName: '',
    isEmployee: false,
  });
  const [createUserLoading, setCreateUserLoading] = useState(false);
  const [deleteUserId, setDeleteUserId] = useState<number | null>(null);
  const [showEditUserModal, setShowEditUserModal] = useState(false);
  const [editUserData, setEditUserData] = useState<{
    sellerId: number;
    email: string;
    firstName: string;
    lastName: string;
    isEmployee: boolean;
  } | null>(null);
  const [editUserLoading, setEditUserLoading] = useState(false);

  useEffect(() => {
    loadBasars();
  }, []);

  useEffect(() => {
    if (selectedBasarId) loadSellers();
  }, [selectedBasarId]);

  async function loadBasars() {
    try {
      const res = await fetch('/api/basars');
      if (!res.ok) return;
      const data = await res.json();
      const relevant: Basar[] = (data.basars ?? []).filter((b: Basar) => !b.isArchived && b.status !== 'DRAFT');
      setBasars(relevant);
      const defaultId = pickDefaultBasarId(relevant);
      setSelectedBasarId(defaultId);
      if (!defaultId) setLoading(false); // no basar → nothing to load, don't spin forever
    } catch (error) {
      console.error('Error loading basars:', error);
      setLoading(false);
    }
  }

  async function loadSellers() {
    setLoading(true);
    try {
      const sellersData = await fetchAllSellers(selectedBasarId);
      setSellers(sellersData);
    } catch (error) {
      console.error('Error loading sellers:', error);
    } finally {
      setLoading(false);
    }
  }

  async function handleShowQr(sellerId: number) {
    try {
      const res = await fetch(`/api/sellers/${sellerId}/qr`);
      if (res.ok) {
        const data = await res.json();
        setQrDialog({ sellerId, imageDataUrl: data.qrCode });
      } else {
        setMessage('Fehler beim Laden des QR-Codes');
        setTimeout(() => setMessage(''), 3000);
      }
    } catch (error) {
      console.error('Error loading QR code:', error);
      setMessage('Fehler beim Laden des QR-Codes');
      setTimeout(() => setMessage(''), 3000);
    }
  }

  function copyEmails() {
    const emails = sortedSellers.map(s => s.email).join(', ');
    navigator.clipboard.writeText(emails);
    alert('E-Mails kopiert!');
  }

  /**
   * Exportiert, was gerade in der Tabelle steht – inklusive Filter und Sortierung. Alles
   * andere wäre überraschend: wer auf „Mitarbeiter" filtert und exportiert, erwartet
   * Mitarbeiter in der Datei, nicht 357 Zeilen.
   */
  async function exportXlsx() {
    const basar = basars.find(b => b.id === selectedBasarId);
    if (!basar) return;
    setExporting(true);
    try {
      // Erst beim Klick geladen: die Bibliothek wiegt gut ein Megabyte und wird nur hier
      // gebraucht. Im Hauptbündel würde sie jeden anderen Seitenaufruf mitbelasten.
      const { default: writeXlsxFile } = await import('write-excel-file/browser');
      const rows = buildSellerExportRows(sortedSellers, `${basar.title} (${STATUS_LABELS[basar.status]})`);
      await writeXlsxFile(rows, {
        sheet: excelSheetName(basar.title),
        columns: SELLER_EXPORT_COLUMNS.map(c => ({
          header: { value: c.header, fontWeight: 'bold' as const },
          width: c.width,
          cell: (row: SellerExportRow) => ({
            value: row[c.key],
            type: c.type,
            ...(c.format ? { format: c.format } : {}),
          }),
        })),
        stickyRowsCount: 1,
      }).toFile(sellerExportFileName(basar.title));
    } catch (error) {
      console.error('/admin/list export error:', error);
      alert('Export fehlgeschlagen.');
    } finally {
      setExporting(false);
    }
  }

  const filteredSellers = sellers.filter(s => {
    // Filter by role
    if (filter === 'seller' && s.isEmployee) return false;
    if (filter === 'employee' && !s.isEmployee) return false;

    // Filter by active status
    if (activeFilter !== 'all') {
      const hasActivity = (s._count?.taskSignups || 0) > 0 || (s._count?.cakes || 0) > 0;
      if (activeFilter === 'active' && !hasActivity) return false;
      if (activeFilter === 'inactive' && hasActivity) return false;
    }
    
    // Filter by participation in the selected basar
    if (sellerStatusFilter !== 'all') {
      const isActive = s.participation?.isActive ?? false;
      if (sellerStatusFilter === 'active' && !isActive) return false;
      if (sellerStatusFilter === 'inactive' && isActive) return false;
    }
    
    return true;
  });

  // Sort filtered sellers
  const sortedSellers = [...filteredSellers].sort((a, b) => {
    if (!sortField) return 0;

    let aValue: string | number;
    let bValue: string | number;

    if (sortField === 'active') {
      // Sort by activity status
      const aHasActivity = (a._count?.taskSignups || 0) > 0 || (a._count?.cakes || 0) > 0;
      const bHasActivity = (b._count?.taskSignups || 0) > 0 || (b._count?.cakes || 0) > 0;
      aValue = aHasActivity ? 1 : 0;
      bValue = bHasActivity ? 1 : 0;
    } else if (sortField === 'sellerId') {
      aValue = a.sellerId;
      bValue = b.sellerId;
    } else if (sortField === 'isEmployee') {
      aValue = a.isEmployee ? 1 : 0;
      bValue = b.isEmployee ? 1 : 0;
    } else if (sortField === 'sellerStatusActive') {
      aValue = a.participation?.isActive ? 1 : 0;
      bValue = b.participation?.isActive ? 1 : 0;
    } else if (sortField === 'firstName' || sortField === 'lastName' || sortField === 'email') {
      aValue = a[sortField]?.toLowerCase() || '';
      bValue = b[sortField]?.toLowerCase() || '';
    } else {
      aValue = String(a[sortField]);
      bValue = String(b[sortField]);
    }

    if (aValue < bValue) return sortDirection === 'asc' ? -1 : 1;
    if (aValue > bValue) return sortDirection === 'asc' ? 1 : -1;
    return 0;
  });

  function handleSort(field: keyof Seller | 'active' | 'sellerStatusActive') {
    if (sortField === field) {
      // Toggle direction if clicking the same field
      setSortDirection(sortDirection === 'asc' ? 'desc' : 'asc');
    } else {
      // New field, default to ascending
      setSortField(field);
      setSortDirection('asc');
    }
  }

  function getSortIcon(field: keyof Seller | 'active' | 'sellerStatusActive') {
    if (sortField !== field) return ' ↕';
    return sortDirection === 'asc' ? ' ↑' : ' ↓';
  }

  // Eine Quelle für Tabelle und Export – siehe app/lib/sellerExport.ts.
  function getActiveStatus(seller: Seller) {
    return activityStatus(seller);
  }

  function getActiveClass(seller: Seller) {
    const status = getActiveStatus(seller);
    if (status === 'Aktiv') return 'bg-green-100 text-green-800';
    if (status === 'Inaktiv') return 'bg-red-100 text-red-800';
    return 'bg-gray-100 text-gray-500';
  }

  // Die Toggle-Routen bekommen den Zielwert, nicht "umschalten": ein Doppelklick setzt ihn zweimal.
  async function setEmployeeStatus(sellerId: number, value: boolean) {
    try {
      const res = await fetch('/api/admin/toggle-employee-status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sellerId, value }),
      });

      if (res.ok) {
        const data = await res.json();
        setMessage(data.message);
        setTimeout(() => setMessage(''), 3000);
        loadSellers(); // Reload list
      } else {
        const data = await res.json();
        setMessage('Fehler: ' + (data.error || 'Unbekannter Fehler'));
        setTimeout(() => setMessage(''), 5000);
      }
    } catch (error) {
      console.error('Error toggling employee status:', error);
      setMessage('Fehler beim Ändern der Rolle');
      setTimeout(() => setMessage(''), 5000);
    }
  }

  async function setCashierStatus(sellerId: number, value: boolean) {
    try {
      const res = await fetch('/api/admin/toggle-cashier-status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sellerId, value }),
      });

      if (res.ok) {
        const data = await res.json();
        setMessage(data.message);
        setTimeout(() => setMessage(''), 3000);
        loadSellers();
      } else {
        const data = await res.json();
        setMessage('Fehler: ' + (data.error || 'Unbekannter Fehler'));
        setTimeout(() => setMessage(''), 5000);
      }
    } catch (error) {
      console.error('Error toggling cashier status:', error);
      setMessage('Fehler beim Ändern des Kassierer-Status');
      setTimeout(() => setMessage(''), 5000);
    }
  }

  async function setOrgaStatus(sellerId: number, value: boolean) {
    try {
      const res = await fetch('/api/admin/toggle-orga-status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sellerId, value }),
      });
      const data = await res.json();
      if (res.ok) {
        setMessage(data.message);
        setTimeout(() => setMessage(''), 3000);
        loadSellers();
      } else {
        setMessage('Fehler: ' + (data.error || 'Unbekannter Fehler'));
        setTimeout(() => setMessage(''), 5000);
      }
    } catch (error) {
      console.error('Error toggling orga status:', error);
      setMessage('Fehler beim Ändern des Orga-Status');
      setTimeout(() => setMessage(''), 5000);
    }
  }

  function toggleSellerStatus(sellerId: number) {
    if (!selectedBasarId) return;
    const seller = sellers.find(s => s.sellerId === sellerId);
    if (!seller) return;
    // Deaktivieren → erst bestätigen, aktivieren → sofort.
    if (seller.participation?.isActive) {
      setDeactivateSeller(seller);
      return;
    }
    applySellerStatus(seller, true);
  }

  async function applySellerStatus(seller: Seller, nextActive: boolean) {
    const previous = seller.participation ?? null;
    // Optimistic update — Button reagiert sofort, kein Reload der ganzen Liste.
    setSellers(prev => prev.map(s =>
      s.sellerId === seller.sellerId
        ? { ...s, participation: { ...previous, isActive: nextActive, activatedAt: previous?.activatedAt ?? null } }
        : s
    ));

    try {
      const res = await fetch(`/api/basars/${selectedBasarId}/participation`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sellerId: seller.sellerId, isActive: nextActive }),
      });

      if (res.ok) {
        setMessage(nextActive ? 'Teilnahme aktiviert' : 'Teilnahme deaktiviert');
        setTimeout(() => setMessage(''), 3000);
      } else {
        const data = await res.json();
        setSellers(prev => prev.map(s => s.sellerId === seller.sellerId ? { ...s, participation: previous } : s));
        setMessage('Fehler: ' + (data.error || 'Unbekannter Fehler'));
        setTimeout(() => setMessage(''), 5000);
      }
    } catch (error) {
      console.error('Error toggling participation:', error);
      setSellers(prev => prev.map(s => s.sellerId === seller.sellerId ? { ...s, participation: previous } : s));
      setMessage('Fehler beim Ändern der Teilnahme');
      setTimeout(() => setMessage(''), 5000);
    }
  }

  async function resetPassword(sellerId: number | null = resetPasswordSellerId) {
    if (!sellerId) return;

    setResetPasswordLoading(true);
    try {
      const res = await fetch('/api/admin/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sellerId }),
      });

      if (res.ok) {
        const data = await res.json();
        setMessage(data.message);
        setTimeout(() => setMessage(''), 5000);
      } else {
        const data = await res.json();
        setMessage('Fehler: ' + (data.error || 'Unbekannter Fehler'));
        setTimeout(() => setMessage(''), 5000);
      }
    } catch (error) {
      console.error('Error resetting password:', error);
      setMessage('Fehler beim Zurücksetzen des Passworts');
      setTimeout(() => setMessage(''), 5000);
    } finally {
      setResetPasswordLoading(false);
      setResetPasswordSellerId(null);
    }
  }

  async function handleGlobalReset() {
    if (!selectedBasarId) return;
    setGlobalResetLoading(true);
    try {
      const res = await fetch(`/api/basars/${selectedBasarId}/participation/reset`, {
        method: 'POST',
      });
      const data = await res.json();
      if (res.ok) {
        setMessage(data.message);
        setShowResetConfirm1(false);
        setShowResetConfirm2(false);
        setTimeout(() => setMessage(''), 5000);
        loadSellers();
      } else {
        setMessage('Fehler: ' + data.error);
        setTimeout(() => setMessage(''), 5000);
      }
    } catch {
      setMessage('Ein Fehler ist aufgetreten.');
      setTimeout(() => setMessage(''), 5000);
    } finally {
      setGlobalResetLoading(false);
    }
  }

  async function handleCreateUser() {
    if (!newUserData.email || !newUserData.firstName || !newUserData.lastName) {
      setMessage('Bitte alle Felder ausfüllen');
      setTimeout(() => setMessage(''), 3000);
      return;
    }

    setCreateUserLoading(true);

    try {
      const res = await fetch('/api/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include', // Ensure cookies are sent
        body: JSON.stringify(newUserData),
      });

      const data = await res.json();

      if (res.ok) {
        setMessage(`Benutzer erfolgreich angelegt! Verkäufer-Nr: ${data.sellerId}. Login-Daten wurden per E-Mail versendet.`);
        setShowCreateUserModal(false);
        setNewUserData({ email: '', firstName: '', lastName: '', isEmployee: false });
        setTimeout(() => setMessage(''), 5000);
        loadSellers();
      } else {
        setMessage('Fehler: ' + (data.error || 'Ein Fehler ist aufgetreten'));
        setTimeout(() => setMessage(''), 5000);
      }
    } catch (error) {
      console.error('Error creating user:', error);
      setMessage('Fehler beim Anlegen des Benutzers');
      setTimeout(() => setMessage(''), 5000);
    } finally {
      setCreateUserLoading(false);
    }
  }

  async function deleteUser(sellerId: number | null = deleteUserId) {
    if (!sellerId) return;

    setDeleteUserLoading(true);
    try {
      const res = await fetch('/api/admin/delete-user', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sellerId }),
      });

      if (res.ok) {
        const data = await res.json();
        setMessage(data.message);
        setTimeout(() => setMessage(''), 5000);
        loadSellers();
      } else {
        const data = await res.json();
        setMessage('Fehler: ' + (data.error || 'Unbekannter Fehler'));
        setTimeout(() => setMessage(''), 5000);
      }
    } catch (error) {
      console.error('Error deleting user:', error);
      setMessage('Fehler beim Löschen des Benutzers');
      setTimeout(() => setMessage(''), 5000);
    } finally {
      setDeleteUserLoading(false);
      setDeleteUserId(null);
    }
  }

  function openEditModal(seller: Seller) {
    setEditUserData({
      sellerId: seller.sellerId,
      email: seller.email,
      firstName: seller.firstName,
      lastName: seller.lastName,
      isEmployee: seller.isEmployee,
    });
    setShowEditUserModal(true);
  }

  async function handleEditUser() {
    if (!editUserData) return;

    if (!editUserData.email || !editUserData.firstName || !editUserData.lastName) {
      setMessage('Bitte alle Felder ausfüllen');
      setTimeout(() => setMessage(''), 3000);
      return;
    }

    setEditUserLoading(true);

    try {
      const res = await fetch('/api/admin/edit-user', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(editUserData),
      });

      const data = await res.json();

      if (res.ok) {
        setMessage(`Benutzer erfolgreich aktualisiert!`);
        setShowEditUserModal(false);
        setEditUserData(null);
        setTimeout(() => setMessage(''), 5000);
        loadSellers();
      } else {
        setMessage('Fehler: ' + (data.error || 'Ein Fehler ist aufgetreten'));
        setTimeout(() => setMessage(''), 5000);
      }
    } catch (error) {
      console.error('Error editing user:', error);
      setMessage('Fehler beim Bearbeiten des Benutzers');
      setTimeout(() => setMessage(''), 5000);
    } finally {
      setEditUserLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-gray-100">
      <Header
        links={getNavLinks({ role: 'admin' }, 'helferliste')}
      />

      <div className="max-w-7xl mx-auto p-8">
        {message && (
          <div className="mb-4 p-4 bg-blue-100 text-blue-800 rounded-lg font-medium">
            {message}
          </div>
        )}
        
        {/* Global Actions */}
        <div className="mb-8 bg-white rounded-lg shadow-md p-6">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <h2 className="text-2xl font-bold text-gray-800">Globale Aktionen</h2>
            {/* Ein select ohne Breitenbegrenzung wird so breit wie seine längste Option
                und ragt damit auf dem Handy rechts aus der Karte heraus. */}
            {basars.length > 0 && (
              <label className="w-full sm:w-auto min-w-0 text-sm text-gray-600 flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-2">
                <span className="flex-shrink-0">Teilnahme-Basar:</span>
                <select
                  value={selectedBasarId}
                  onChange={(e) => setSelectedBasarId(e.target.value)}
                  className="w-full sm:w-auto sm:max-w-xs min-w-0 truncate border border-gray-300 rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  {basars.map(b => (
                    <option key={b.id} value={b.id}>{b.title} ({STATUS_LABELS[b.status]})</option>
                  ))}
                </select>
              </label>
            )}
          </div>

          {basars.length === 0 && (
            <p className="text-amber-700 text-sm mb-4">
              Kein Basar vorhanden – Teilnahme-Status kann erst nach Anlage eines Basars verwaltet werden.
            </p>
          )}

          <div className="flex flex-col md:flex-row items-start gap-4">
            <div className="flex-1">
              <p className="text-gray-600 mb-2">
                Setzen Sie die Teilnahme aller Verkäufer (inkl. Mitarbeiter) am gewählten Basar auf &quot;Inaktiv&quot;.
              </p>
              <button
                onClick={() => setShowResetConfirm1(true)}
                disabled={!selectedBasarId}
                className="bg-red-600 hover:bg-red-700 text-white font-bold py-2 px-4 rounded disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Teilnahme für diesen Basar zurücksetzen
              </button>
            </div>

            <div className="flex-1">
              <p className="text-gray-600 mb-2">
                Neuen Verkäufer oder Mitarbeiter anlegen.
              </p>
              <button
                onClick={() => setShowCreateUserModal(true)}
                className="bg-green-600 hover:bg-green-700 text-white font-bold py-2 px-4 rounded"
              >
                Neuer User anlegen
              </button>
            </div>
          </div>
        </div>

        {/* Confirmation Modal 1 */}
        {showResetConfirm1 && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
            <div role="dialog" aria-modal="true" className="bg-white p-8 rounded-lg shadow-xl max-w-md w-full">
              <h3 className="text-xl font-bold mb-4">Wirklich?</h3>
              <p className="mb-6">
                Möchten Sie wirklich die Teilnahme aller Verkäufer für{' '}
                <strong>{basars.find(b => b.id === selectedBasarId)?.title ?? 'diesen Basar'}</strong> auf inaktiv setzen?
              </p>
              <div className="flex justify-end gap-4">
                <button
                  onClick={() => setShowResetConfirm1(false)}
                  className="px-4 py-2 text-gray-600 hover:bg-gray-100 rounded"
                >
                  Abbrechen
                </button>
                <button
                  onClick={() => {
                    setShowResetConfirm1(false);
                    setShowResetConfirm2(true);
                  }}
                  className="px-4 py-2 bg-red-600 text-white rounded hover:bg-red-700"
                >
                  Ja, wirklich
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Confirmation Modal 2 */}
        {showResetConfirm2 && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
            <div role="dialog" aria-modal="true" className="bg-white p-8 rounded-lg shadow-xl max-w-md w-full border-4 border-red-500">
              <h3 className="text-xl font-bold mb-4 text-red-600">Wirklich wirklich?</h3>
              <p className="mb-6 font-bold text-gray-800">Dies kann nicht rückgängig gemacht werden!</p>
              <div className="flex justify-end gap-4">
                <button
                  onClick={() => setShowResetConfirm2(false)}
                  className="px-4 py-2 text-gray-600 hover:bg-gray-100 rounded"
                >
                  Abbrechen
                </button>
                <button
                  onClick={handleGlobalReset}
                  className="px-4 py-2 bg-red-600 text-white rounded hover:bg-red-700 font-bold disabled:bg-gray-400"
                  disabled={globalResetLoading}
                >
                  {globalResetLoading ? 'Wird zurückgesetzt...' : 'JA, ALLES ZURÜCKSETZEN'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Password Reset Confirmation Modal */}
        {resetPasswordSellerId && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
            <div role="dialog" aria-modal="true" className="bg-white p-8 rounded-lg shadow-xl max-w-md w-full">
              <h3 className="text-xl font-bold mb-4 text-gray-800">Passwort zurücksetzen?</h3>
              <p className="mb-6 text-gray-800">Der Nutzer erhält per E-Mail einen Link (1 Stunde gültig), um ein neues Passwort zu setzen. Das bisherige Passwort gilt bis dahin weiter.</p>
              <div className="flex justify-end gap-4">
                <button
                  onClick={() => setResetPasswordSellerId(null)}
                  className="px-4 py-2 text-gray-600 hover:bg-gray-100 rounded"
                >
                  Abbrechen
                </button>
                <button
                  onClick={() => resetPassword()}
                  className="px-4 py-2 bg-blue-600 text-white rounded hover:bg-blue-700 disabled:bg-gray-400"
                  disabled={resetPasswordLoading}
                >
                  {resetPasswordLoading ? 'Wird gesendet...' : 'Ja, zurücksetzen'}
                </button>
              </div>
            </div>
          </div>
        )}

        {deactivateSeller && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
            <div role="dialog" aria-modal="true" className="bg-white p-8 rounded-lg shadow-xl max-w-md w-full">
              <h3 className="text-xl font-bold mb-2 text-red-600">Teilnahme deaktivieren?</h3>
              <p className="mb-4 text-gray-800">
                {deactivateSeller.firstName} {deactivateSeller.lastName} (Nr. {deactivateSeller.sellerId}) wird von diesem Basar abgemeldet.
              </p>
              <div className="bg-amber-50 border border-amber-200 rounded-lg p-4 mb-6 text-sm text-amber-900">
                <p className="font-semibold">Achtung:</p>
                <p>Der Platz wird sofort freigegeben. Eine erneute Aktivierung ist nur möglich, solange noch Plätze frei sind – ist der Basar dann voll, kann die Teilnahme nicht wiederhergestellt werden.</p>
              </div>
              <div className="flex justify-end gap-4">
                <button
                  onClick={() => setDeactivateSeller(null)}
                  className="px-4 py-2 text-gray-600 hover:bg-gray-100 rounded"
                >
                  Abbrechen
                </button>
                <button
                  onClick={() => { const s = deactivateSeller; setDeactivateSeller(null); applySellerStatus(s, false); }}
                  className="px-4 py-2 bg-red-600 text-white rounded hover:bg-red-700"
                >
                  Ja, deaktivieren
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Delete User Confirmation Modal */}
        {deleteUserId && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
            <div role="dialog" aria-modal="true" className="bg-white p-8 rounded-lg shadow-xl max-w-md w-full">
              <h3 className="text-xl font-bold mb-4 text-red-600">Benutzer löschen?</h3>
              <p className="mb-6 text-gray-800">Möchten Sie diesen Benutzer wirklich löschen? Diese Aktion kann nicht rückgängig gemacht werden! Konten mit Basar-Teilnahmen, Archiv-Artikeln, Kassenbuchungen, Stornos oder Kuchen lehnt der Server ab.</p>
              <div className="flex justify-end gap-4">
                <button
                  onClick={() => setDeleteUserId(null)}
                  className="px-4 py-2 text-gray-600 hover:bg-gray-100 rounded"
                >
                  Abbrechen
                </button>
                <button
                  onClick={() => deleteUser()}
                  className="px-4 py-2 bg-red-600 text-white rounded hover:bg-red-700 disabled:bg-gray-400"
                  disabled={deleteUserLoading}
                >
                  {deleteUserLoading ? 'Wird gelöscht...' : 'Ja, löschen'}
                </button>
              </div>
            </div>
          </div>
        )}

        {qrDialog && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" onClick={() => setQrDialog(null)}>
            <div role="dialog" aria-modal="true" className="bg-white p-6 rounded-lg shadow-xl max-w-sm w-full text-center" onClick={e => e.stopPropagation()}>
              <h3 className="text-xl font-bold mb-4 text-gray-800">QR-Code Nr. {qrDialog.sellerId}</h3>
              {/* eslint-disable-next-line @next/next/no-img-element -- data-URL aus der API: next/image optimiert sie nicht */}
              <img src={qrDialog.imageDataUrl} alt={`QR-Code von Verkäufer ${qrDialog.sellerId}`} className="mx-auto w-64 h-64" />
              <button
                onClick={() => setQrDialog(null)}
                className="mt-4 px-4 py-2 text-gray-600 hover:bg-gray-100 rounded"
              >
                Schließen
              </button>
            </div>
          </div>
        )}

        {/* Edit User Modal */}
        {showEditUserModal && editUserData && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
            <div role="dialog" aria-modal="true" className="bg-white p-8 rounded-lg shadow-xl max-w-md w-full">
              <h3 className="text-xl font-bold mb-4">Benutzer bearbeiten (#{editUserData.sellerId})</h3>
              
              <div className="space-y-4">
                <div>
                  <label htmlFor="edit-email" className="block text-sm font-medium text-gray-700 mb-1">E-Mail</label>
                  <input
                    id="edit-email"
                    type="email"
                    value={editUserData.email}
                    onChange={(e) => setEditUserData({ ...editUserData, email: e.target.value })}
                    className="w-full px-3 py-2 border border-gray-300 rounded focus:ring-2 focus:ring-blue-500"
                    required
                  />
                </div>
                <div>
                  <label htmlFor="edit-firstName" className="block text-sm font-medium text-gray-700 mb-1">Vorname</label>
                  <input
                    id="edit-firstName"
                    type="text"
                    value={editUserData.firstName}
                    onChange={(e) => setEditUserData({ ...editUserData, firstName: e.target.value })}
                    className="w-full px-3 py-2 border border-gray-300 rounded focus:ring-2 focus:ring-blue-500"
                    required
                  />
                </div>
                <div>
                  <label htmlFor="edit-lastName" className="block text-sm font-medium text-gray-700 mb-1">Nachname</label>
                  <input
                    id="edit-lastName"
                    type="text"
                    value={editUserData.lastName}
                    onChange={(e) => setEditUserData({ ...editUserData, lastName: e.target.value })}
                    className="w-full px-3 py-2 border border-gray-300 rounded focus:ring-2 focus:ring-blue-500"
                    required
                  />
                </div>
                <div className="flex items-center">
                  <input
                    type="checkbox"
                    id="edit-isEmployee"
                    checked={editUserData.isEmployee}
                    onChange={(e) => setEditUserData({ ...editUserData, isEmployee: e.target.checked })}
                    className="mr-2 h-4 w-4"
                  />
                  <label htmlFor="edit-isEmployee" className="text-sm font-medium text-gray-700">
                    Mitarbeiter (sonst Verkäufer)
                  </label>
                </div>
              </div>

              <div className="flex justify-end gap-4 mt-6">
                <button
                  onClick={() => {
                    setShowEditUserModal(false);
                    setEditUserData(null);
                  }}
                  className="px-4 py-2 text-gray-600 hover:bg-gray-100 rounded"
                  disabled={editUserLoading}
                >
                  Abbrechen
                </button>
                <button
                  onClick={handleEditUser}
                  className="px-4 py-2 bg-blue-600 text-white rounded hover:bg-blue-700 disabled:bg-gray-400"
                  disabled={editUserLoading}
                >
                  {editUserLoading ? 'Speichern...' : 'Speichern'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Create User Modal */}
        {showCreateUserModal && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
            <div role="dialog" aria-modal="true" className="bg-white p-8 rounded-lg shadow-xl max-w-md w-full">
              <h3 className="text-xl font-bold mb-4 text-gray-800">Neuer User anlegen</h3>
              
              <div className="space-y-4">
                <div>
                  <label htmlFor="new-email" className="block text-sm font-medium text-gray-700 mb-1">
                    E-Mail *
                  </label>
                  <input
                    id="new-email"
                    type="email"
                    value={newUserData.email}
                    onChange={(e) => setNewUserData({ ...newUserData, email: e.target.value })}
                    className="w-full p-2 border border-gray-300 rounded focus:outline-none focus:ring-2 focus:ring-blue-500 text-gray-800"
                    placeholder="email@beispiel.de"
                    disabled={createUserLoading}
                  />
                </div>

                <div>
                  <label htmlFor="new-firstName" className="block text-sm font-medium text-gray-700 mb-1">
                    Vorname *
                  </label>
                  <input
                    id="new-firstName"
                    type="text"
                    value={newUserData.firstName}
                    onChange={(e) => setNewUserData({ ...newUserData, firstName: e.target.value })}
                    className="w-full p-2 border border-gray-300 rounded focus:outline-none focus:ring-2 focus:ring-blue-500 text-gray-800"
                    placeholder="Max"
                    disabled={createUserLoading}
                  />
                </div>

                <div>
                  <label htmlFor="new-lastName" className="block text-sm font-medium text-gray-700 mb-1">
                    Nachname *
                  </label>
                  <input
                    id="new-lastName"
                    type="text"
                    value={newUserData.lastName}
                    onChange={(e) => setNewUserData({ ...newUserData, lastName: e.target.value })}
                    className="w-full p-2 border border-gray-300 rounded focus:outline-none focus:ring-2 focus:ring-blue-500 text-gray-800"
                    placeholder="Mustermann"
                    disabled={createUserLoading}
                  />
                </div>

                <div>
                  <label htmlFor="new-role" className="block text-sm font-medium text-gray-700 mb-1">
                    Rolle *
                  </label>
                  <select
                    id="new-role"
                    value={newUserData.isEmployee ? 'employee' : 'seller'}
                    onChange={(e) => setNewUserData({ ...newUserData, isEmployee: e.target.value === 'employee' })}
                    className="w-full p-2 border border-gray-300 rounded focus:outline-none focus:ring-2 focus:ring-blue-500 text-gray-800"
                    disabled={createUserLoading}
                  >
                    <option value="seller">Verkäufer</option>
                    <option value="employee">Mitarbeiter</option>
                  </select>
                </div>
              </div>

              <div className="flex justify-end gap-4 mt-6">
                <button
                  onClick={() => {
                    setShowCreateUserModal(false);
                    setNewUserData({ email: '', firstName: '', lastName: '', isEmployee: false });
                  }}
                  className="px-4 py-2 text-gray-600 hover:bg-gray-100 rounded"
                  disabled={createUserLoading}
                >
                  Abbrechen
                </button>
                <button
                  onClick={handleCreateUser}
                  className="px-4 py-2 bg-green-600 text-white rounded hover:bg-green-700 disabled:bg-gray-400"
                  disabled={createUserLoading}
                >
                  {createUserLoading ? 'Anlegen...' : 'Anlegen'}
                </button>
              </div>
            </div>
          </div>
        )}
        
        {/* flex-wrap + volle Breite je Filter: nebeneinander passen drei Selects plus Button
            auf ein Handy nicht und schieben die Zeile über den rechten Rand. */}
        <div className="mb-6 flex flex-wrap items-end gap-4">
          <div className="w-full sm:w-auto min-w-0">
            <label htmlFor="filter-role" className="block text-sm font-medium text-gray-700 mb-2">Rolle</label>
            <select
              id="filter-role"
              value={filter}
              onChange={(e) => setFilter(e.target.value as typeof filter)}
              className="w-full sm:w-auto p-2 border border-gray-300 rounded focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="all">Alle</option>
              <option value="seller">Verkäufer</option>
              <option value="employee">Mitarbeiter</option>
            </select>
          </div>

          <div className="w-full sm:w-auto min-w-0">
            <label htmlFor="filter-participation" className="block text-sm font-medium text-gray-700 mb-2">Teilnahme</label>
            <select
              id="filter-participation"
              value={sellerStatusFilter}
              onChange={(e) => setSellerStatusFilter(e.target.value as typeof sellerStatusFilter)}
              className="w-full sm:w-auto p-2 border border-gray-300 rounded focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="all">Alle</option>
              <option value="active">Aktiv</option>
              <option value="inactive">Inaktiv</option>
            </select>
          </div>

          <div className="w-full sm:w-auto min-w-0">
            <label htmlFor="filter-active" className="block text-sm font-medium text-gray-700 mb-2">Aktiv (MA in eine Liste eingetragen?)</label>
            <select
              id="filter-active"
              value={activeFilter}
              onChange={(e) => setActiveFilter(e.target.value as typeof activeFilter)}
              className="w-full sm:w-auto p-2 border border-gray-300 rounded focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="all">Alle</option>
              <option value="active">Aktiv</option>
              <option value="inactive">Inaktiv</option>
            </select>
          </div>

          <div className="w-full sm:w-auto sm:ml-auto flex flex-col sm:flex-row gap-2">
            <button
              onClick={copyEmails}
              className="w-full sm:w-auto bg-yellow-500 hover:bg-yellow-600 text-gray-800 px-4 py-2 rounded font-medium shadow"
            >
              E-Mails kopieren
            </button>
            {/* Ohne gewählten Basar fehlt die Zuordnung der Spalten „Teilnahme" und
                „AGB/DS" – eine Datei, die das offenlässt, ist nicht auswertbar. */}
            <button
              onClick={exportXlsx}
              disabled={!selectedBasarId || exporting || sortedSellers.length === 0}
              title={selectedBasarId ? 'Gefilterte Liste als Excel-Datei herunterladen' : 'Erst einen Basar wählen'}
              className="w-full sm:w-auto bg-green-600 hover:bg-green-700 text-white px-4 py-2 rounded font-medium shadow disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {exporting ? 'Erstelle…' : `Excel-Export (${sortedSellers.length})`}
            </button>
          </div>
        </div>

        {loading ? (
          <div className="text-center py-8">Lädt...</div>
        ) : (
          <div className="bg-white/90 backdrop-blur-sm rounded-lg shadow-lg overflow-x-auto">
            <table className="min-w-full table-fixed">
              <thead className="bg-gray-50 border-b">
                <tr>
                  <th 
                    className="w-16 px-2 py-3 text-left text-xs font-medium text-gray-500 uppercase cursor-pointer hover:bg-gray-100"
                    onClick={() => handleSort('sellerId')}
                  >
                    Nr{getSortIcon('sellerId')}
                  </th>
                  <th className="w-12 px-2 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                    QR
                  </th>
                  <th 
                    className="w-16 px-2 py-3 text-left text-xs font-medium text-gray-500 uppercase cursor-pointer hover:bg-gray-100"
                    onClick={() => handleSort('isEmployee')}
                  >
                    Rolle{getSortIcon('isEmployee')}
                  </th>
                  <th 
                    className="w-20 px-2 py-3 text-left text-xs font-medium text-gray-500 uppercase cursor-pointer hover:bg-gray-100"
                    onClick={() => handleSort('sellerStatusActive')}
                  >
                    Teilnahme{getSortIcon('sellerStatusActive')}
                  </th>
                  <th className="w-28 px-2 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                    AGB/DS
                  </th>
                  <th 
                    className="w-20 px-2 py-3 text-left text-xs font-medium text-gray-500 uppercase cursor-pointer hover:bg-gray-100"
                    onClick={() => handleSort('active')}
                  >
                    Aktiv (in eine Liste eingetragen?){getSortIcon('active')}
                  </th>
                  <th 
                    className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase cursor-pointer hover:bg-gray-100"
                    onClick={() => handleSort('firstName')}
                  >
                    Name{getSortIcon('firstName')}
                  </th>
                  <th 
                    className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase cursor-pointer hover:bg-gray-100"
                    onClick={() => handleSort('email')}
                  >
                    E-Mail{getSortIcon('email')}
                  </th>
                  <th className="w-44 px-2 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                    Aktionen
                  </th>
                </tr>
              </thead>
              <tbody className="bg-white divide-y divide-gray-200">
                {sortedSellers.length > 0 ? (
                  sortedSellers.map((seller) => (
                    <tr key={seller.sellerId} className="hover:bg-gray-50">
                      <td className="px-2 py-2 whitespace-nowrap text-sm font-mono text-gray-900">
                        {seller.sellerId}
                      </td>
                      <td className="px-2 py-2 whitespace-nowrap text-sm">
                        <button
                          onClick={() => handleShowQr(seller.sellerId)}
                          className="px-2 py-1 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded text-xs font-medium transition-colors"
                          title="QR-Code anzeigen (wird bei Bedarf geladen)"
                        >
                          QR
                        </button>
                      </td>
                      <td className="px-2 py-2 whitespace-nowrap text-sm">
                        <span
                          className={`px-2 py-1 text-xs rounded font-medium ${
                            seller.isEmployee
                              ? 'bg-green-100 text-green-800'
                              : 'bg-blue-100 text-blue-800'
                          }`}
                        >
                          {seller.isEmployee ? 'M' : 'V'}
                        </span>
                        {seller.isOrga && (
                          <span className="ml-1 px-2 py-1 text-xs rounded font-medium bg-amber-100 text-amber-800"
                            title="Orga: in jedem Basar angemeldet, kein Artikellimit">
                            Orga
                          </span>
                        )}
                      </td>
                      <td className="px-2 py-2 whitespace-nowrap text-sm">
                        {selectedBasarId ? (
                          <span className={`px-2 py-1 text-xs rounded font-medium ${seller.participation?.isActive ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'}`}>
                            {seller.participation?.viaOrga ? 'Aktiv (Orga)' : seller.participation?.isActive ? 'Aktiv' : 'Inaktiv'}
                          </span>
                        ) : (
                          <span className="text-gray-400">–</span>
                        )}
                      </td>
                      {/* Zustimmung zu AGB und Datenschutzerklärung. Fehlt sie, ist das ein
                          gültiger Zustand (Altbestand oder vom Admin aktiviert) – deshalb
                          neutral „Keine" statt einer Fehlermeldung. */}
                      <td className="px-2 py-2 whitespace-nowrap text-sm">
                        {!selectedBasarId ? (
                          <span className="text-gray-400">–</span>
                        ) : seller.participation?.termsAcceptedAt ? (
                          <span
                            className="px-2 py-1 text-xs rounded font-medium bg-green-100 text-green-800"
                            title={consentSummary(seller.participation)}
                          >
                            {new Date(seller.participation.termsAcceptedAt).toLocaleDateString('de-DE')}
                          </span>
                        ) : (
                          <span className="px-2 py-1 text-xs rounded font-medium bg-gray-100 text-gray-600" title={consentSummary(seller.participation)}>
                            Keine
                          </span>
                        )}
                      </td>
                      <td className="px-2 py-2 whitespace-nowrap text-sm">
                        <span className={`px-2 py-1 text-xs rounded font-medium ${getActiveClass(seller)}`}>
                          {getActiveStatus(seller)}
                        </span>
                      </td>
                      <td className="px-3 py-2 text-sm text-gray-900 truncate">
                        {seller.firstName} {seller.lastName}
                      </td>
                      <td className="px-3 py-2 text-sm text-gray-600 truncate">
                        {seller.email}
                      </td>
                      <td className="px-2 py-2 whitespace-nowrap text-sm">
                        <div className="flex gap-1 flex-wrap">
                          <button
                            onClick={() => openEditModal(seller)}
                            className="px-2 py-1 bg-blue-500 hover:bg-blue-600 text-white rounded text-xs font-medium transition-colors"
                            title="Benutzer bearbeiten"
                          >
                            Edit
                          </button>
                          <button
                            onClick={() => setEmployeeStatus(seller.sellerId, !seller.isEmployee)}
                            className="px-2 py-1 bg-yellow-500 hover:bg-yellow-600 text-gray-800 rounded text-xs font-medium transition-colors"
                            title={seller.isEmployee ? 'Zu Verkäufer machen' : 'Zu Mitarbeiter machen'}
                          >
                            {seller.isEmployee ? '→VK' : '→MA'}
                          </button>
                          <button
                            onClick={() => toggleSellerStatus(seller.sellerId)}
                            disabled={!selectedBasarId || !!seller.participation?.viaOrga}
                            className={`px-2 py-1 rounded text-xs font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
                              seller.participation?.isActive
                                ? 'bg-red-500 hover:bg-red-600 text-white'
                                : 'bg-green-500 hover:bg-green-600 text-white'
                            }`}
                            title={seller.participation?.viaOrga
                              ? 'Orga ist in jedem Basar angemeldet – dafür zuerst das Orga-Kennzeichen entfernen.'
                              : seller.participation?.isActive ? 'Teilnahme deaktivieren' : 'Teilnahme aktivieren'}
                          >
                            {seller.participation?.isActive ? 'Deakt' : 'Akt'}
                          </button>
                          {/* Orga ist ein Zusatz zum Mitarbeiter – für Verkäufer gibt es den
                              Schalter nicht, die Route weist das ebenfalls ab. */}
                          {seller.isEmployee && (
                            <button
                              onClick={() => setOrgaStatus(seller.sellerId, !seller.isOrga)}
                              className={`px-2 py-1 rounded text-xs font-medium transition-colors ${
                                seller.isOrga
                                  ? 'bg-amber-500 hover:bg-amber-600 text-white'
                                  : 'bg-gray-200 hover:bg-gray-300 text-gray-700'
                              }`}
                              title={seller.isOrga
                                ? 'Orga entfernen (dann gelten wieder Anmeldung und Artikellimit)'
                                : 'Als Orga kennzeichnen: in jedem Basar angemeldet, kein Artikellimit'}
                            >
                              {seller.isOrga ? 'Orga✓' : 'Orga'}
                            </button>
                          )}
                          <button
                            onClick={() => setCashierStatus(seller.sellerId, !seller.isCashier)}
                            className={`px-2 py-1 rounded text-xs font-medium transition-colors ${
                              seller.isCashier
                                ? 'bg-purple-600 hover:bg-purple-700 text-white'
                                : 'bg-gray-200 hover:bg-gray-300 text-gray-700'
                            }`}
                            title={seller.isCashier ? 'Als Kassierer deaktivieren' : 'Als Kassierer aktivieren'}
                          >
                            {seller.isCashier ? 'Kas✓' : 'Kas'}
                          </button>
                          <button
                            onClick={() => setResetPasswordSellerId(seller.sellerId)}
                            className="px-2 py-1 bg-blue-500 hover:bg-blue-600 text-white rounded text-xs font-medium transition-colors"
                            title="Passwort zurücksetzen und per E-Mail senden"
                          >
                            PW↻
                          </button>
                          <button
                            onClick={() => setDeleteUserId(seller.sellerId)}
                            className="px-2 py-1 bg-red-600 hover:bg-red-700 text-white rounded text-xs font-medium transition-colors"
                            title="Benutzer löschen"
                          >
                            DEL
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={9} className="px-4 py-8 text-center text-gray-500">
                      Keine Einträge gefunden
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}

        <div className="mt-4 text-sm text-gray-600">
          Gesamt: {sortedSellers.length} {filter === 'seller' ? 'Verkäufer' : filter === 'employee' ? 'Mitarbeiter' : 'Einträge'}
        </div>
      </div>
    </div>
  );
}
