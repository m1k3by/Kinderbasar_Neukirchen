---
name: db-roundtrips
description: >
  Leitplanke für jeden Code, der mit einer Datenbank spricht: Die Kosteneinheit ist der
  Roundtrip, nicht die Abfrage. IMMER verwenden, wenn Datenzugriff geschrieben, geändert oder
  geprüft wird (ORM-Aufrufe, rohes SQL, Transaktionen), wenn eine Schleife einen `await` auf die
  Datenbank enthält, wenn eine Liste, ein Import, ein Speichern oder ein Export "langsam ist",
  "lange dauert" oder in ein Timeout läuft - auch wenn niemand die Datenbank erwähnt - und beim
  Lesen von Antwortzeiten oder Logs eines langsamen Endpunkts.
---

# Datenbank-Roundtrips

Die Kosteneinheit für Datenzugriff ist nicht die Abfrage. Sie ist der **Roundtrip**. Jedes
Statement zahlt die volle Laufzeit zwischen Anwendung und Datenbank, egal wie klein es ist.
Code mit O(n) Statements fällt lokal nicht auf (unter 1 ms je Roundtrip) und ist auf jeder
echten Strecke teuer: Serverless-Funktion zu einer Datenbank in einer anderen Zone, ein Pooler
dazwischen, ein VPN.

**Faustregel: eine fachliche Operation = O(1) Roundtrips.** Nicht O(Zeilen), nicht O(Tiefe
einer Kette), nicht O(Kinder).

Rechenbeispiel: 300 Statements bei 80 ms Laufzeit sind 24 Sekunden. Derselbe Code braucht lokal
eine halbe Sekunde, und alle Tests sind grün. Der einzige Fehler ist die Zahl der Statements.

## Warnzeichen - anhalten und beheben

- `await` auf die Datenbank in `for`, `while`, `forEach` oder `map`. Der Klassiker.
- `Promise.all` über viele Einzelabfragen. Es läuft parallel, bleibt aber O(n) Statements und
  belegt den Verbindungspool.
- Ein Nachschlagen je Element in einer Verarbeitungsschleife (`findUnique`, `findFirst`).
- Eine Kette oder ein Baum, der mit einer Abfrage je Stufe abgelaufen wird.
- Zeilen zum Client laden, nur um sie kaum verändert zurückzuschreiben (Kopieren, Importieren).
  Diese Daten mussten den Server nie verlassen.
- Eine ganze Zeile laden, wenn drei Felder gebraucht werden, vor allem mit großen Spalten
  (Dateiinhalt, Bild, langer Text). Das ist kein Roundtrip-Fehler, aber derselbe Blick.
- Eine Schleife mit Schreibzugriffen in einer interaktiven Transaktion. Sie läuft auf einer
  Verbindung. Jeder Roundtrip verlängert die gehaltene Sperre.

## Fix-Leiter - nimm die höchste Stufe, die passt

1. **Bewege die Daten gar nicht.** Kopiere und wandle auf dem Server: `INSERT ... SELECT`,
   `UPDATE ... FROM`, `updateMany`, `deleteMany`. Der Client sendet Entscheidungen (Ids,
   Parameter), keine Zeilen.
2. **Eine Abfrage statt n.** Lade die ganze Arbeitsmenge vorab (`where: { id: { in: ids } }`,
   `include`, Join, rekursive CTE für Ketten). Laufe sie danach im Speicher ab.
3. **Zeilen des Clients bündeln.** Ein Statement für viele Zeilen (`createMany`,
   `createManyAndReturn`, mehrzeiliges parametrisiertes `INSERT`). Sehr große Mengen in Blöcke
   teilen. PostgreSQL erlaubt höchstens 65 535 Parameter je Statement.
4. **Kein handgeschriebenes Statement je Zeile.** Das ist die einzige Form, die nie bündelt.

Rohes SQL bleibt parametrisiert (Tagged Template). Eine schnellere Abfrage ist kein Grund für
zusammengesetzte Zeichenketten.

## Diagnose - messen, bevor du beschuldigst

Ein langsamer Endpunkt ist einer von drei Fällen. Die Fixes sind verschieden.

- **Geschwätzigkeit** (dieser Skill): viele kleine Statements. Beleg: Die Wartezeit auf den
  Server ist viel größer als die Übertragung. Zwischen zwei Logzeilen liegt eine stille Lücke.
  Wenige Zeilen trotz langer Dauer. Laufzeit mal geschätzte Statement-Zahl ergibt etwa die
  gemessene Zeit.
- **Menge oder Plan**: wenige Statements, aber langsam. Beleg: viele Zeilen, große Spalten,
  fehlender Index, hohe Last auf der Datenbank.
- **Sperren**: allein schnell, unter Last langsam.

Gemessen wird nie durch Ausprobieren gegen eine Produktivdatenbank. Was sich nur dort messen
ließe, wird gerechnet und als Schätzung benannt.

## Regeln beim Schreiben und Prüfen

- Nenne für jede Datenzugriffs-Funktion die Zahl der Roundtrips als Funktion der Eingabegröße.
  Ist sie nicht O(1), begründe es.
- Ein Test mit gemockter Datenbank zeigt keine Laufzeit. Er kann aber die Zahl der Aufrufe
  festhalten: Bei 50 Elementen wird der Schreibzugriff einmal aufgerufen, nicht 50-mal.
- Gib nie Code frei, der nur gegen eine lokale Datenbank lief, ohne die Statement-Zahl mit
  einer echten Laufzeit zu multiplizieren.
- Eine Änderung, die mengenbasiertes SQL in Anwendungscode verlegt, braucht ein
  Leistungskriterium ("Operation X bleibt unter Y Sekunden"). Mengenbasiertes SQL ist meist
  mengenbasiert, weil jemand den Preis schon einmal bezahlt hat.

## Bericht beim Prüfen

Je Befund eine Zeile: Fundstelle (`datei:zeile`), heutige Roundtrips als O(...), die Stufe der
Leiter, die es behebt, und die geschätzte Zeit vorher und nachher mit der angenommenen Laufzeit.
Kein Befund für Code, der schon O(1) je Operation ist.
