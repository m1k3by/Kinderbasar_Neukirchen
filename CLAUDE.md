# CLAUDE.md

Projektregeln für Kinderbasar Neukirchen (Next.js 16 App Router, React 19, TypeScript, Prisma/PostgreSQL, Tailwind v4, Deployment auf Vercel).

---

## Befehle

```bash
npm run dev            # Dev-Server
npm run build          # prisma generate + prisma migrate deploy + next build
npm run lint           # ESLint
npm run test:run       # Vitest einmalig
npm run test:coverage  # Coverage (Schwellwert 90 %)
npm run db:push        # Prisma-Schema anwenden – nur lokal!
```

> **`npm run lint` lintet auch die Kopien unter `.claude/worktrees/`** – `eslint.config.mjs`
> ignoriert nur `.next`, `out`, `build`. Am 10.11.2026 meldete der Lauf 372 Probleme, die
> meisten aus alten Worktree-Ständen. Für die Frage „habe ich etwas kaputt gemacht" deshalb
> die geänderten Dateien direkt prüfen (`npx eslint <dateien> > datei.txt`) und gegen den Stand
> davor halten (`git show HEAD:<datei>` → `npx eslint --stdin --stdin-filename <datei>`).

> **Migrationen laufen im Build.** `npm run build` ruft `prisma migrate deploy` auf, bevor
> `next build` startet. Grund: am 19.08.2026 ging die Seite auf 500, weil vier Migrationen
> vom 17.08. als Code deployt, aber nie gegen die Datenbank ausgeführt wurden
> (`The column Basar.maxArticlesPerEmployee does not exist in the current database`, P2022).
> Solange das Anwenden ein manueller Schritt war, konnte er vergessen werden. Nebenwirkung
> mit Absicht: ist die Datenbank beim Build nicht erreichbar, scheitert das Deployment —
> besser als eine Seite, die erst zur Laufzeit auseinanderfliegt.
>
> **`db push` niemals gegen die Produktivdatenbank.** Es gleicht das Tabellenschema ab, führt
> aber die Migrations-SQL nicht aus – von Migrationen angelegte Daten fehlen dann. Produktiv
> gilt `prisma migrate deploy`. Wenn eine Migration Daten braucht (Seed-Zeilen, Backfills),
> muss der Code den Fall „Daten fehlen" zusätzlich selbst abfangen können, statt ihn als
> regulären Zustand zu interpretieren.

Tests liegen unter `__tests__/` und decken `app/lib/**` und `app/api/**` ab. Prisma und externe Dienste (Mail, QR) werden pro Testdatei gemockt.

### Testregeln

> **Ein Mock, der sich anders verhält als das echte System, widerlegt keine falsche Annahme – er bestätigt sie.** Alle Tests sind vollständig gemockt, keiner spricht mit Postgres. Deshalb gelten drei Regeln:

1. **`Decimal`-Spalten mit `dec()` mocken**, nie als `number` – siehe `__tests__/helpers/decimal.ts`. Prisma liefert `Prisma.Decimal`, dessen `valueOf()` ein String ist: `0 + dec(2.50) + dec(3.00)` ergibt `"02.53"`, nicht `5.5`. Nur Werte aus JSON-Request-Bodys bleiben `number`. Betroffen sind `Article.price`, `SellerArticle.price`, `Sale.salePrice`, `Basar.commissionPercent`, `Basar.entryFee`, `BasarSeller.commissionOverride` und alle vier `Settlement`-Beträge.
2. **Wirkung prüfen, nicht nur den Statuscode.** Bei 401/403 ist der Code der ganze Vertrag – bei allem, was schreibt, nicht. Ein Storno, der `isCancelled: false` setzt, liefert ebenfalls 200.
3. **Bei `$transaction` die Argumente der Schreiboperationen prüfen.** Ein gemocktes `$transaction` führt nichts aus; ohne Argumentprüfung ist der gesamte fachliche Inhalt ungetestet.

Wer einen Fehler behebt, baut ihn danach einmal wieder ein und prüft, dass der neue Test rot wird. Ein Test, der ohne diesen Nachweis geschrieben wurde, ist nicht als Regressionsschutz belegt.

---

## Struktur

- `app/api/**` – Route Handler. Auth immer über `app/lib/apiAuth.ts` (`getAuth()`), nie selbst JWT parsen.
- `app/lib/**` – geteilte Logik (Auth, Mail, Zeitfenster, Größen, Rate Limiting). Neue Geschäftslogik gehört hierhin, nicht in Page-Komponenten – nur so ist sie testbar.
- `app/admin | seller | employee/**` – rollenspezifische Oberflächen.
- `prisma/schema.prisma` – Datenmodell.
- `.claude/skills/**` – Arbeitsabläufe für Agenten, siehe unten.

---

## Skills (`.claude/skills/`)

- **`code-rules`** – laden, bevor Code geschrieben, geändert oder geprüft wird. Sprachneutrale
  Regeln: Entscheidungen sichtbar schreiben, Namen, laut scheitern, Meldungen, Kommentare,
  auf bestehenden Mechanismen aufbauen.
- **`change-review`** – ausführen, wenn eine Änderung fertig ist: vor „fertig“, vor der
  Commit-Message, vor einem Pull Request. Mechanischer Lauf, jeder Hunk in seiner Datei,
  zweiter Leser, Checkliste.
- **`db-roundtrips`** – bei jedem Datenzugriff und bei „ist langsam“: eine fachliche Operation
  braucht O(1) Roundtrips, keine Abfrage in einer Schleife.
- **`claims-with-evidence`** – bei jeder Aussage über das Verhalten des Systems, bei
  Nutzertexten und Statuslisten: geprüft mit Beleg, oder ausdrücklich als Annahme markiert.

Bei Widerspruch gilt diese Datei vor den Skills.

---

## PDF & Druck – verbindliche Regeln

> **Grundsatz: Ein PDF muss auf jedem Gerät bitgleich sein und auf jedem Drucker identisch herauskommen.**
> iOS, iPadOS, Android, Windows, macOS, Linux – Handy, Tablet, Notebook. Es darf keine Diskrepanz geben.
> Das gilt besonders für Etiketten: sie werden auf vorgestanzte Bögen (Avery Zweckform 3475, 70 × 36 mm, 3 × 8 = 24 pro A4-Bogen) gedruckt. Schon 2 mm Abweichung zerstören den Bogen.

### Verboten

- **Kein `window.print()` für Etiketten oder andere maßhaltige Ausgaben.** Kein `window.open()` mit HTML-Bogen, kein `@page`/`@media print`-CSS als Layoutgrundlage.
  *Warum:* iOS Safari ignoriert `@page { margin: 0 }`, erzwingt eigene Druckränder (~14 mm) und skaliert den Inhalt per Shrink-to-Fit. Gemessen an einem realen Etikettenbogen: Faktor **0,866** → Spaltenraster 60,7 mm statt 70 mm, Zeilenraster 31,1 mm statt 36 mm. Bei Zeile 8 sind das **21 mm Versatz** – die Etiketten sind unbrauchbar. Der Fehler steckt dann bereits in der Datei, kein Druckdialog kann ihn noch korrigieren.
- **Kein `html2canvas`, kein HTML-zu-PDF im Browser.** Ergebnis hängt von Viewport, DPR, Systemschriften und Engine ab.
- **Keine Systemschriften.** Nur PDF-Standardfonts (Helvetica) oder eingebettete Fonts. `Arial` existiert auf Linux/Android nicht und fällt auf eine andere Metrik zurück.
- **Kein Layout, das exakt die volle Papierbreite ausnutzt**, ohne Sicherheitsabstand nach innen (siehe unten).

### Vorgeschrieben

1. **PDF serverseitig erzeugen**, als Route Handler mit `Content-Type: application/pdf`, z. B. `GET /api/basars/[id]/labels.pdf`. Das Gerät lädt eine fertige Datei herunter und rendert nichts selbst – damit ist Geräteunabhängigkeit strukturell garantiert und nicht nur getestet.
2. **Absolute Koordinaten in Millimetern**, `new jsPDF({ unit: 'mm', format: 'a4' })`. Keine relativen Layouts, kein Textfluss, kein Umbruch durch die Engine. Jede Position wird berechnet:
   ```ts
   const x = col * 70;          // Spaltenraster
   const y = 4.5 + row * 36;    // Zeilenraster, 4.5 mm Bogenrand oben
   ```
3. **QR-Codes als Vektor zeichnen**, nicht als PNG einbetten:
   ```ts
   const qr = QRCode.create(code, { errorCorrectionLevel: 'M' });
   const n = qr.modules.size;              // z. B. 21
   const m = sizeMm / (n + 2 * quietZone); // Modulkantenlänge in mm
   // pro gesetztem Modul: doc.rect(x, y, m, m, 'F')
   ```
   Vektor ist auflösungsunabhängig, scannt bei jeder Drucker-DPI sauber und macht das PDF um Größenordnungen kleiner. Ein 300-px-PNG auf 17 mm ist bei 600 dpi bereits interpoliert.
4. **`doc.viewerPreferences({ PrintScaling: 'None' })` setzen.** Das ist ein *Hinweis* an den Viewer, im Druckdialog „Tatsächliche Größe" vorzuwählen. Adobe Acrobat/Reader wertet ihn aus; Firefox/pdf.js ignoriert ihn nachweislich (Bugzilla 1243580), Chrome ebenfalls nicht zuverlässig. Deshalb ersetzt er nicht Punkt 5.
5. **Der Nutzer muss trotzdem informiert werden**: sichtbarer Hinweis an der Download-Stelle – *„Beim Drucken ‚Tatsächliche Größe' / 100 % wählen, nicht ‚An Seite anpassen'."*
6. **Mindestens 5 mm Inhaltsabstand zur Papierkante.** Avery 3475 hat keine Ränder – 3 × 70 mm = exakt 210 mm. Typische Laser- und Tintendrucker haben aber 4–5 mm nicht bedruckbaren Rand. Inhalt in der linken/rechten Etikettenspalte muss deshalb ≥ 5 mm eingerückt sein, sonst wird er abgeschnitten – unabhängig von der Skalierung.
7. **Jeder PDF-Link braucht `target="_blank"` und `rel="noopener"`.** Die App läuft als PWA mit
   `display: standalone` (`public/manifest.json`): vom iPhone-Home-Bildschirm gestartet hat sie
   keine Adressleiste, keine Tabs und keinen Zurück-Knopf. Wird dieses eine Fenster zum PDF
   navigiert, führt kein Weg zurück – der Nutzer muss die App beenden und neu starten und
   verliert dabei alles Nichtgespeicherte. `download` allein genügt nicht: iOS entscheidet
   selbst, ob es die Datei lädt oder anzeigt. Mit `_blank` übernimmt Safari das PDF und das
   App-Fenster bleibt unberührt stehen.

### Bestehende Stellen

Umsetzungsdetails für den Etikettenbogen: **[docs/spec-etiketten-pdf.md](docs/spec-etiketten-pdf.md)**

| Ort | Zweck | Status |
|---|---|---|
| `app/lib/labels.ts` + `app/api/basars/[id]/labels.pdf/route.ts` | Etikettenbogen | ✅ serverseitig, absolute mm, Vektor-QR |
| `app/lib/settlementPdf.ts` + `app/api/basars/[id]/settlements/[sellerIdParam]/abrechnung.pdf/route.ts` | Abrechnung (Verkäufer + Admin, ein gemeinsamer Generator) | ✅ serverseitig, absolute mm |
| `app/api/articles/[qrCode]/qr/route.ts` | QR als PNG (Bildschirmanzeige) | ✅ – für PDF stattdessen Vektor zeichnen |

### Prüfung bei Änderungen an PDFs

Nach jeder Änderung an einer PDF-Ausgabe: Datei erzeugen und die Geometrie messen, nicht nur ansehen. Erwartet für den Etikettenbogen:

- MediaBox `0 0 595.2756 841.8898` (A4)
- Spaltenraster 198,43 pt (70 mm), Zeilenraster 102,05 pt (36 mm)
- keine Skalierungsmatrix ≠ 1 auf Seitenebene

---

## Sonstige Konventionen

- Sprache der Oberfläche und aller Nutzertexte: **Deutsch**.
- Beträge über `fmt()` formatieren, Währung `€` mit schmalem Abstand davor.
- Verkäufernummer (`sellerId`) ist permanent und basarübergreifend stabil; QR-Codes von Artikeln dürfen sich bei Wiederverwendung über Basare hinweg **nicht** ändern (sonst müsste neu gedruckt werden).
- Fehler in Route Handlern: `console.error` mit Routenpfad als Präfix, nach außen generische Meldung.

- **`console.error` ist eine überwachte Schnittstelle, kein Ausguss.** `instrumentation.ts`
  installiert beim Start `installErrorLogger()` (`app/lib/errorLog.ts`); der ersetzte
  `console.error` ruft erst das Original auf und schreibt danach eine Zeile in `ErrorLog`,
  sichtbar unter `/admin/logs` samt Zahl in der Admin-Navigation. Deshalb ist die Konvention
  `console.error('METHODE /pfad error:', error)` keine Kosmetik mehr: alles vor dem ersten
  Doppelpunkt landet als Fundstelle in der Tabelle, ein `Error` unter den Argumenten liefert
  den Stack. Wer stattdessen still schluckt (`catch {}`) oder eine Ausnahme in eine harmlose
  Antwort verwandelt, macht den Fehler weiterhin unsichtbar – genau der Zustand, den
  `/admin/logs` beenden soll.
  *Warum zentral statt 93 Aufrufe umschreiben:* ein `logError()`-Helfer hätte 93 Änderungen
  gekostet und beim 94. Aufruf schon wieder gefehlt. Der Abgriff erfasst auch jede Stelle,
  die es noch nicht gibt.
  Der Import in `instrumentation.ts` ist **dynamisch und auf `NEXT_RUNTIME === 'nodejs'`
  beschränkt**: `middleware.ts` läuft in der Edge Runtime, und Prisma ist dort nicht lauffähig.
  Browserfehler kommen über `app/components/ErrorReporter.tsx` und `app/global-error.tsx`
  nach `POST /api/errors` – die Route liegt bewusst **nicht** im `matcher` von
  `middleware.ts`, weil ein Absturz auf `/login` gerade Nichtangemeldete trifft. Nur dieser
  Weg kennt die Verkäufernummer; Serverzeilen haben keinen Request-Kontext und lassen
  `sellerId` leer. `ADMIN_ALERT_EMAIL` schaltet zusätzlich eine Alarmmail frei (höchstens
  eine pro Stunde, über die bestehende `MailQueue`). Aufgeräumt wird nach 30 Tagen im
  täglichen Lauf von `GET /api/cron/mail-queue` – ohne Aufräumer wächst eine Tabelle, die
  bei jedem `console.error` beschrieben wird, unbegrenzt.
- **Orga (`Seller.isOrga`) ist ein Zusatzkennzeichen für Mitarbeiter, kein eigener Rang.**
  Nur der Admin setzt es (`app/api/admin/toggle-orga-status`), und es hat genau zwei
  Wirkungen: die Person gilt in **jedem** Basar als teilnehmend, ohne sich zu aktivieren
  (`app/lib/participation.ts`), und für sie greift **kein** Artikellimit
  (`app/lib/articleLimits.ts` gibt `Infinity` zurück). Die Teilnahme wird bewusst *abgeleitet*
  statt gespeichert – sonst müssten beim Setzen des Kennzeichens und beim Anlegen jedes neuen
  Basars Zeilen nachgezogen werden, und beides liefe bei der ersten vergessenen Stelle
  auseinander. `BasarSeller.maxArticlesOverride` sticht weiterhin alles, auch Orga: sonst
  ließe sich eine Orga-Person gar nicht mehr begrenzen. Beim Zurückstufen zum Verkäufer fällt
  das Kennzeichen mit weg (`toggle-employee-status`) – ein Verkäufer mit stehengebliebenem
  Orga-Kennzeichen hätte unsichtbar kein Limit, weil die Oberfläche den Schalter nur
  Mitarbeitern zeigt.

- **Wer eine Mail einreiht, muss sie auch zustellen lassen.** `MailQueue` wird an zwei
  Stellen gefüllt (`app/api/register`, `app/api/basars/[id]/participation`); beide rufen
  danach `after(() => deliverMail(id))` auf (`app/lib/mailQueue.ts`). `after()` läuft nach
  der Antwort, aber in derselben Invocation – der Nutzer wartet nicht auf SMTP, die Mail
  geht trotzdem sofort raus. Zweiter Riegel: `GET /api/cron/mail-queue` (Vercel Cron,
  `vercel.json`, abgesichert über `CRON_SECRET`) arbeitet ab, was liegen blieb.
  Derselbe Lauf löscht **zugestellte** Mails nach 30 Tagen. `MailQueue.html` enthält den
  vollständigen Mailtext, bei Registrierungen also das Temp-Passwort im Klartext – ohne
  Aufräumer bleibt das unbegrenzt liegen und wandert in jede Sicherung mit hinaus (am
  20.09.2026 gemessen: 194 Zeilen, 5,5 % der Sicherungsdatei). Gelöscht wird **nur**
  `SENT`: `PENDING` ist eine Mail, auf die jemand wartet, `FAILED` der Beleg, dass eine
  nicht ankam, und die Grundlage zum Nachsenden. Ein `deleteMany` ohne den Statusfilter
  räumt beides mit weg und liefert dabei genauso 200.
  *Warum zwei:* vom 06.08. bis 26.08.2026 gab es **keinen** Auslöser. Commit `6988ac7`
  ersetzte `await sendMail(...)` durch `mailQueue.create(...)` und legte die
  Verarbeitungs-Route samt 187 Zeilen Tests an – nur niemanden, der sie aufruft. 36 Mails
  lagen 20 Tage unversendet, alle mit `attempts: 0`. **Es gibt keinen Unit-Test für „diese
  Funktion hat einen Aufrufer".** Wer eine synchrone Wirkung durch eine Warteschlange
  ersetzt, liefert den Auslöser im selben Commit mit.

- **Aufgaben sind basarübergreifend, ihre Anmeldungen nicht.** `Task` hat bewusst kein
  `basarId` – dieselben Schichten wiederholen sich jeden Basar, eine Kopie pro Basar wäre
  nur Pflegearbeit. `TaskSignup` und `Cake` haben eines, und `basarId` gehört in den
  Unique-Key (`@@unique([taskId, sellerId, basarId])`): ohne ihn könnte sich niemand im
  nächsten Basar für eine Schicht eintragen, für die er im letzten eingetragen war.
  `GET /api/tasks` und `GET /api/cakes` verlangen `basarId` als Pflichtparameter, ebenso
  die beiden `clear-*`-Routen – **kein stiller Fallback auf „alle Basare"**. Bei
  `clear-task-signups` hängt daran die gesamte Historie: ein `deleteMany({})` ohne `where`
  löscht die Anmeldungen sämtlicher Basare und liefert dabei ebenfalls 200.

- **Eine Zahl, die aus einem optionalen Feld kommt, das die API nicht mehr liefert, ist
  stumm falsch.** `/admin/tasks` zeigte monatelang „0 / 8 Helfer": die Projektion in
  `app/api/tasks/route.ts` hatte `_count` entfernt („never read by any consumer" – die Seite
  las es), und `task._count?.signups || 0` machte daraus wortlos eine 0. Kein Fehler, kein
  Log, und weil das Feld im Interface optional deklariert war, auch keine Typwarnung.
  Konsequenz: Felder, die eine Seite tatsächlich braucht, nicht optional deklarieren, und
  bei Projektionsänderungen die *Argumente* von `findMany` testen – ein gemocktes Prisma
  ignoriert `select` vollständig, die Antwort im Test beweist darüber nichts.
  **Die Regel lautet „so deklarieren, wie die Route es tatsächlich liefert", nicht „nie
  optional".** Umgekehrt geht es genauso schief: `GET /api/basars/[id]` hängt `basarSellers`
  nur in den Admin-Zweig, `/admin/basars/[id]` ist laut `middleware.ts` aber auch für
  Kassierer erreichbar. Als Pflichtfeld deklariert, winkte TypeScript ein
  `basarSellers.length` durch – und die Seite stürzte am 05.09.2026 für jeden Kassierer beim
  Rendern ab (`Cannot read properties of undefined`). Ein bedingt geliefertes Feld gehört
  optional deklariert; dann erzwingt der Compiler die Absicherung an jeder Zugriffsstelle.
  Gefunden hat das nicht ein Test, sondern `/admin/logs` – mit Route und Verkäufernummer.

- **`npm run test:e2e` (Playwright) deckt die Naht zwischen API und Seite ab**, die die
  Unit-Tests strukturell nicht erreichen: Helfer meldet sich an, trägt sich in mehrere
  Schichten ein, Admin sieht dieselben Zahlen – pro Basar (`e2e/helferliste.spec.ts`).
  Braucht eine **eigene, leere** Postgres-Datenbank in `.env.test` (Vorlage:
  `.env.test.example`); der Seed leert Tabellen und verweigert den Dienst ohne
  `E2E_ALLOW_RESET=1` sowie sobald er fremde Verkäufer vorfindet. Läuft lokal, nicht im
  Build – der läuft auf Vercel gegen die Produktivdatenbank.

- **Artikel-Archiv (`SellerArticle`) überlebt das Basar-Ende.** Ob ein Archiv-Eintrag beim nächsten Basar wieder übernehmbar ist, entscheidet ausschließlich, ob ein damit verknüpfter `Article` den Status `SOLD` erreicht hat (`app/api/seller-articles/route.ts`, `soldPreviously`): nicht verkaufte Artikel (`AVAILABLE`/`RETURNED`) bleiben übernehmbar, verkaufte Artikel dauerhaft nicht – unabhängig davon, in wie vielen weiteren Basaren der Eintrag seitdem aufgetaucht ist.

---

## Zugriff & Nebenläufigkeit

Aus dem Review vom 10./11.11.2026 (Ablauf: Skill `pr-review`). Jede Regel hier stand vorher
nirgends und war genau einmal gebrochen.

- **Eine Route ist erst geschützt, wenn sie selbst `requireAuth()` / `requireAdmin()` /
  `requireCashier()` aufruft.** Der `matcher` in `middleware.ts` ist eine zweite Schranke,
  keine erste, und deckt nicht alles ab: `/api/change-password` stand nicht darin und rief
  auch nichts auf – bis 11.11.2026 konnte jeder ohne Anmeldung das Passwort jeder
  Verkäufernummer setzen. Bewusst offen sind nur `login`, `logout`, `register`,
  `password-reset/*`, `errors`, `posts/[id]/datei` (nur veröffentlichte Beiträge) und
  `cron/mail-queue` (eigenes `CRON_SECRET`). Wer eine Route
  anlegt, die nicht unter einem Präfix des `matcher` liegt, prüft das ausdrücklich. Der alte
  Test rief die Route ohne Cookie auf und erwartete 200 – grün, und genau der Fehler.
- **„Für mich selbst" heißt: Identität aus dem Token, nie aus dem Body.** Ein mitgeschicktes
  `sellerId` wird bei Selbstbedienungs-Routen ignoriert (`change-password`, `me/role`,
  `seller-articles`). Wo ein Admin für andere handeln darf (`participation`, `cakes`,
  `task-signups`), wird der Body-Wert gegen `auth.sellerId` geprüft.
- **Rechte, die der Admin entziehen kann, kommen aus der Datenbank, nicht aus dem Token.**
  Das Token gilt drei Tage (`app/lib/auth.ts`) und behält seinen Stand. `requireCashier()`
  liest `isCashier` deshalb je Anfrage nach, die Artikelrouten `isEmployee`/`isOrga`. Kostet
  einen Lesezugriff; dafür wirkt „Kasse entzogen" sofort statt am Montag. Tests von Routen
  hinter `requireCashier()` brauchen `seller.findUnique` im Prisma-Mock.
- **Prüfen und Schreiben gehören hinter dieselbe Sperre.** Zählung, „gibt es schon?" und
  Limit vor der Transaktion sind bei Doppeltipp oder zwei Tabs wertlos: beide Requests
  bestehen. Muster: `SELECT 1 FROM "BasarSeller" WHERE id = … FOR UPDATE` als erstes Statement
  einer interaktiven Transaktion, danach zählen, prüfen, schreiben
  (`POST /api/basars/[id]/articles`, `…/articles/import`; für Helferschichten die Sperre auf
  `Task` in `task-signups`; für Teilnehmerplätze die Sperre auf
  `Basar` in `participation`). In einer interaktiven Transaktion **ein** Statement für viele
  Zeilen (`createManyAndReturn`), keine Schleife – sie läuft auf einer Verbindung, jeder
  Roundtrip verlängert die gehaltene Sperre. Und der auslösende Knopf wird während der
  Anfrage gesperrt. Ein gemocktes `$transaction` beweist die Sperre nicht; getestet wird die
  Reihenfolge (`invocationCallOrder`: Sperre vor Zählung vor Schreiben).
- **Fremde Eingabe wird maskiert, bevor sie in Mail-HTML landet.** React maskiert selbst,
  Template-Strings nicht. `POST /api/errors` steht ohne Anmeldung offen, und seine Meldung
  ging unmaskiert in die Alarmmail an den Admin – vom eigenen Absender, also ein fertiger
  Phishing-Weg. `escapeHtml()` liegt in `app/lib/errorLog.ts`; wer eine zweite Stelle
  braucht, zieht die Funktion nach `app/lib/` um, statt sie zu kopieren.
- **`isEmployee` schreibt nur `app/lib/employeeRole.ts`** – `setEmployeeStatus()` oder, wenn
  im selben Update weitere Felder stehen, `employeeStatusData()`. `admin/edit-user` schrieb
  das Feld direkt und ließ beim Zurückstufen das Orga-Kennzeichen stehen. Gilt allgemein:
  steht irgendwo „der einzige Ort, an dem das passiert", nach allen Schreibern des *Feldes*
  greppen, nicht nach den Aufrufern des Helfers.
- **Der lokale Dev-Server hängt an der Produktivdatenbank.** Sicherheitslücken werden deshalb
  am Code und per Test belegt, nicht durch Ausprobieren gegen den laufenden Server.

### Offene Befunde (Stand 11.11.2026)

Belegt, aber bewusst nicht behoben. Wer einen erledigt, streicht ihn hier. Die übrigen Punkte
des Reviews (Link ohne Basar-ID, Löschsperre über fremde Basar-ID, verbrannte Mail-Versuche,
überbuchbare Helferschicht, Provisionssatz auf den Abrechnungen, Axiom ohne Frist, veraltete
Spec) sind am 11.11.2026 behoben worden, jeweils mit Test.

- **CSP mit `unsafe-eval` auch in Produktion** (`next.config.ts`, begründet mit dem
  Dev-Modus). Nicht angefasst, weil es sich lokal nicht prüfen lässt: der Dev-Modus braucht
  `unsafe-eval` selbst, und ein Produktions-Build ruft `prisma migrate deploy` gegen die
  Produktivdatenbank auf. Betroffen wäre vor allem der QR-Scanner der Kasse – eine Änderung
  hier gehört auf ein Preview-Deployment und wird dort einmal geklickt.
- **Passwort ändern fragt das alte Passwort nicht ab – das bleibt so** (Entscheidung Nutzer,
  11.11.2026). Kein offener Befund mehr; steht hier, damit es nicht erneut als Lücke
  gemeldet oder „behoben" wird.
- **`BasarSeller.commissionOverride` hat keinen Schreiber.** Keine Route und keine
  Oberfläche setzt das Feld; es wirkt nur, wenn es jemand direkt in der Datenbank setzt.
  Abrechnung, beide PDFs und die Verkäuferseite rechnen und drucken dann einheitlich damit.
- **Log-Weiterleitung nach Axiom:** die weitergeleiteten Zeilen enthalten neben
  Verkäufernummern auch IP-Adressen, User-Agents und gekürzte E-Mail-Adressen und Namen und
  gehen in die Region US-East (laut Kommentar in `app/lib/logForward.ts` eine Entscheidung
  vom 10.11.2026).
  Kein Fehler, aber wer neue `console.log`-Zeilen schreibt, schreibt sie auch dorthin.

---

## Wächter (`.claude/guard.js`)

Ein `PreToolUse`-Hook (`.claude/settings.json`) verweigert drei Befehlsklassen, die
hier nachweislich Schaden angerichtet haben. Die Regeln standen vorher als Prosa in
dieser Datei und wurden trotzdem gebrochen – deshalb jetzt als Schranke:

| Blockiert | Grund | Stattdessen |
|---|---|---|
| Lint-, Test-, Build- und `tsc`-Läufe **mit Pipe** | `$?` stammt vom letzten Glied der Pipeline. Hat dreimal ein falsches „Lint sauber" erzeugt | Ohne Pipe, Ausgabe in eine Datei umleiten, Datei lesen |
| `git checkout --`, `git restore`, `git stash` | Setzt auf HEAD, nicht auf den Arbeitsstand. Hat drei fertige API-Routen gelöscht | `git show HEAD:<datei>` für den Vergleich |
| `prisma db push`, wenn die URL aus `.env` nicht lokal ist | Führt die Migrations-SQL nicht aus – Ursache der Ausfälle vom 11.08. und 19.08.2026 | `prisma migrate deploy` (läuft ohnehin im Build) |

Geprüft wird `POSTGRES_PRISMA_URL` bzw. `DATABASE_URL` aus `.env.local`/`.env`.
Heredoc-Rümpfe werden ignoriert, damit Doku über diese Befehle möglich bleibt; ein
Skript, das diese Befehle als Zeichenkette enthält, löst den Wächter trotzdem aus –
solche Testfälle gehören in eine Datei, nicht auf die Kommandozeile.
Gibt es einen belegten Grund für einen blockierten Befehl, wird der Hook bewusst
abgeschaltet – nicht der Befehl umformuliert, bis er durchrutscht.

Die allgemeinen Arbeitsregeln (belegen statt behaupten, Testlauf-Scope,
Regressionsnachweis) stehen projektübergreifend in `~/.claude/CLAUDE.md`.

---

## Fachliche Wahrheiten

Regeln, die sich **nicht** aus dem Code erschließen lassen und deshalb nicht neu
hergeleitet werden dürfen. Mehrere teure Fehler entstanden genau so: plausible
Regel erfunden, Test dazu geschrieben, beide einig, beide falsch.

- **Verkäufernummern (Entscheidung Nutzer, 24.10.2026)** werden für alle Neuanmeldungen
  (Verkäufer und Mitarbeiter) über die neun Tausender-Blöcke verteilt, runde Nummern zuerst.
  Unter den freien Nummern (1000–9999) gilt `ORDER BY stufe, belegt_im_block, block, nummer`:
  Stufe 1 = Vielfache von 100 (x000 zählt mit), dann Vielfache von 10, dann Einer – eine
  niedrigere Stufe kommt erst dran, wenn in *keinem* Block mehr eine freie Nummer der höheren
  existiert; innerhalb der Stufe der Block mit den wenigsten belegten Nummern *insgesamt*,
  bei Gleichstand der kleinere Block, im Block die kleinste freie Nummer der Stufe.
  Umgesetzt per SQL in `app/api/register/route.ts`; `app/lib/sellerIdAllocation.ts`
  (`pickSellerId`) ist die Spezifikation und muss damit übereinstimmen.
  Die Nummer wird **jedes Mal neu aus der Belegung berechnet**, nie fortgeschrieben
  (**nicht** `MAX + 1`): mit `MAX + 1` stand der Zähler am 26.08.2026 auf 10000, obwohl
  nur 301 von 9000 Nummern belegt waren, und die Registrierung war tot. Die jetzige Form
  heilt einen falschen Zählerstand von selbst.
- **Übernehmbarkeit aus dem Archiv entscheidet allein `SOLD`** – siehe letzter Punkt
  unter „Sonstige Konventionen". Nicht „solange noch ein Artikel dranhängt".
- **Orga ist ein Zusatzkennzeichen, kein Rang** – siehe `Seller.isOrga` oben.

### Ungeklärt – nicht erfinden, sondern fragen

- **Etiketten: Befestigung.** Womit ausgeschnittene Etiketten befestigt werden, ist
  eine Orga-Entscheidung und offen. Stand versehentlich schon zweimal als erfundene
  Regel in Nutzertexten (FAQ, Anleitung). *Geklärt (Orga, 16.10.2026):* die Papierart –
  Etiketten dürfen auf Normalpapier gedruckt und ausgeschnitten werden; dort darf
  „An Seite anpassen“ gewählt werden, falls der Drucker oben/unten abschneidet. Auf
  Etikettenbögen bleibt es bei „Tatsächliche Größe“ / 100 %.
- **Helferschichten: Überschneidungen.** *Im Code nachlesbar (Stand 11.11.2026, hier stand
  bis dahin fälschlich „gibt es nicht"):* `POST /api/task-signups` lehnt eine Anmeldung ab,
  wenn sie sich am selben Tag um mehr als `SHIFT_OVERLAP_TOLERANCE_MIN` (3 Minuten) mit einer
  eigenen Schicht desselben Basars überschneidet (`shiftsOverlap()` in `app/lib/time.ts`).
  Schichten ohne lesbare Zeitangabe werden nicht geprüft. Anleitungen dürfen genau das sagen
  – nicht „Überschneidungen sind ausgeschlossen". Ob die Kulanz von 3 Minuten eine
  Orga-Entscheidung ist, steht nirgends.

Was hier nicht steht und im Code nicht nachlesbar ist, wird in Nutzertexten als
Vermutung gekennzeichnet oder weggelassen.
