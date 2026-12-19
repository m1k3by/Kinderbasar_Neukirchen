---
name: code-rules
description: >
  Sprachneutrale Code-Regeln: Entscheidungen sichtbar schreiben, Namen, laut scheitern, Fehler-
  und Logmeldungen, Kommentare, Trennung von Daten und Anzeige, auf bestehenden Mechanismen
  aufbauen, HTTP-Statuscodes, Tests. IMMER laden, bevor Code geschrieben, geändert oder geprüft wird - TypeScript,
  SQL, Skripte, Konfiguration, Tests, jede andere Sprache - und bevor ein Feature auf einem
  bestehenden Feld, Flag, Format oder einer Nachricht aufbaut. Nicht erst im Review.
---

# Code-Regeln

Die Regeln gelten für jede Sprache. Die Beispiele sind TypeScript.

Rangfolge bei Widerspruch:

1. `CLAUDE.md` des Repos (Projektregeln, fachliche Wahrheiten, Testregeln).
2. Das bestehende Muster im Nachbarcode.
3. Diese Regeln.

Ein Widerspruch wird gemeldet, nicht still aufgelöst.

## Vor dem Schreiben

- Lies die Datei ganz, nicht nur die Stelle. Lies die Geschwister-Funktionen.
- Gleiches wird gleich gemacht: Auth, Fehlerantwort, Validierung, Testaufbau wie im Nachbarcode.
- Eine fachliche Regel, die weder im Code noch in `CLAUDE.md` steht, wird erfragt. Sie wird
  nicht erfunden und nicht mit einem Test "bestätigt".
- Ist offen, wo eine Geschäftslogik hingehört, welche Invariante gespeichert wird oder wie ein
  Vertrag nach außen aussieht: Verfolge die heutigen Pfade und frage den Nutzer mit Beleg und
  Optionen, bevor du den betroffenen Code änderst. Das gilt erneut, wenn die Frage erst beim
  Umsetzen auftaucht. Routine im vereinbarten Entwurf läuft ohne Rückfrage.

## Wiederverwenden vor Definieren

- Vor einer neuen Konstante, einem Enum oder einem Literal für einen Fachbegriff (Status, Rolle,
  Modus): Suche den Typ, der ihn schon modelliert. Eine zweite Schreibweise läuft still auseinander.
  Nicht: `if (basar.status === 'OPEN')` neben einem bestehenden `BasarStatus.OPEN`.
- Vor einem neuen Helfer: Suche im gemeinsamen Code nach einem bestehenden. Ein Helfer, der an
  einer zweiten Stelle gebraucht wird, zieht um. Er wird nicht kopiert.
- Text, der den Wert einer Konstante nennt, wird aus der Konstante gebaut.
  Nicht: `` `Mehr als ${MAX_BYTES} Bytes (4 MB)` ``. Sondern: `` `(${MAX_BYTES / 1024 / 1024} MB)` ``.

## Entscheidungen so schreiben, wie sie entworfen sind

Der Entwurf nennt die Fälle (fehlt / leer / gültig, keiner / einer / viele, Modus A / Modus B).
Der Code hat je Fall einen sichtbaren Zweig, in dieser Reihenfolge.

- Eine Frage je Anweisung: erst "ist es da?", dann "ist es brauchbar?".
- Leite nie eine Unterscheidung neu her, die ein Helfer schon weggeworfen hat. Stelle die rohe
  Frage zuerst, oder nutze einen Helfer, der die Unterscheidung behält.
- Wächter stehen oben und werfen früh. Der Normalfall fällt durch.
- `null` bedeutet je Funktion genau eine Sache. Kann es "fehlt", "leer" und "anderer Modus"
  bedeuten, wird die Funktion geteilt oder gibt einen kleinen Typ zurück, der die Fälle nennt.
- Ein Kommentar, der erklärt, warum eine Zeile funktioniert, heißt: Zeile umschreiben.
- Was das Formular für einen Fall versteckt, wird für diesen Fall nicht geschrieben. Der Wert
  wird dort verworfen, wo das Modell geschrieben wird, nicht beim Umschalten im Formular.

Nicht:
```ts
const title = findText(body, 'title'); // null für "fehlt" und für "leer"
if (title === null) {
  // ein gesetzter, aber leerer Titel darf nicht auf den Standard fallen
  if ('title' in body) throw new Error('Titel fehlt');
  return null;
}
```
Sondern:
```ts
if (!('title' in body)) {
  return null; // kein Titel: der Aufrufer nimmt den Standardtitel
}
const title = findText(body, 'title');
if (title === null) {
  throw new Error('title ist gesetzt, enthält aber keinen Text');
}
```

## Funktionen

- Eine Funktion nimmt, womit sie arbeitet, nicht den Behälter, in dem es liegt. Wer einen
  Eintrag braucht, bekommt den Eintrag, nicht die ganze Map.
- Logik, die einen Test braucht, liegt in einer exportierten Funktion im gemeinsamen Code,
  nicht in einer Seite oder einem Handler vergraben.
- Ein versteckter Nebeneffekt ist eine Lüge durch Weglassen: teilen oder im Namen nennen.

## Namen

Ein Name ist eine Behauptung über den Code. Wer dem Namen traut und getäuscht wird, hat einen
Fehler gefunden, auch wenn der Code läuft. Lies erst den Rumpf, dann den Namen.

1. **Sag, was es tut.** Eine Funktion, die Einträge entfernt, filtert. Sie "behält" nicht.
2. **Sag, woher ein Wert kommt**, wenn es das Konzept an mehreren Orten gibt:
   `persisted…` (Datenbank), `requested…` (Aufrufer), `configured…` (Einstellung), `cached…`,
   `expected…` / `actual…`.
3. **Sag, was eine Sammlung enthält und für wen**: `signupsForBasar`, nie `result`, `list`,
   `items`, `data`, `tmp`.
4. **Booleans sind Ja/Nein-Fragen**: `isOpen`, `hasPin`, `canCancel`. Keine verneinten Namen.
5. **Ein Konzept, ein Wort, überall**: Typ, Spalte, Logzeile, Testname. Zwei Konzepte teilen
   sich nie ein Wort.
6. **Einheit und Art im Namen**, wenn der Typ sie nicht trägt: `timeLimitInSeconds`,
   `priceInCents`, `sellerId` (die Nummer, nicht die Zeilen-Id).
7. **Verben halten ihren Vertrag**:
   `get…` liefert oder wirft · `find…` / `tryGet…` darf `null` liefern · `ensure…` legt an,
   wenn es fehlt · `validate…` wirft bei ungültig · `is… / has… / can…` liefern boolean ohne
   Nebeneffekt · `build… / create…` liefern ein neues Objekt · `apply… / write…` ändern Zustand.
   Kein nacktes `handle`, `process`, `manage`, `do`.
8. **Umbenennen, wenn sich das Verhalten ändert.** Aufrufer, Tests und Logtexte ändern sich
   im selben Commit.
9. **Abkürzen nur, was das Fach abkürzt** (`id`, `qr`, `pdf`). Nicht `cfg`, `res`, `tmp`.

| Nicht | Sondern | Weil |
|---|---|---|
| `getSeller(id)` liefert `null` | `findSeller(id)`, oder in `getSeller` werfen | `get` verspricht ein Ergebnis |
| `const check` | `const isBasarOpen` | ein Boolean nennt seine Frage |
| `keepActive(rows)` entfernt Inaktive | `filterActive(rows)` | es filtert |
| `result` für drei Dinge | `response`, `seller`, `savedSeller` | eine Variable, eine Bedeutung |
| `timeout = 60` | `timeLimitInSeconds = 60` | Einheit im Namen |
| `updateBasar` schließt auch die Kasse | teilen, oder `updateBasarAndCloseTill` | versteckter Nebeneffekt |

## Laut scheitern

Was genau einmal passieren muss, oder vor dem nächsten Schritt passiert sein muss, wirft, wenn
es nicht passiert ist. Ein stilles `return` macht aus einer gebrochenen Invariante Daten, die
leise fehlen.

- Kein `return`, `return null`, `continue` oder leeres Ergebnis in einem Zweig, der "kann nicht
  sein" bedeutet. Werfen, mit der Invariante und den Werten.
- Kein leeres `catch`. Kein `catch`, das nur loggt und weitermacht, außer die Operation ist
  ausdrücklich "best effort". Dann sagt ihr Name es, und das Log sagt, was verloren geht.
- **Kein Rückfallwert auf ein Feld, das da sein muss.** `x?.count || 0` zeigt eine 0, wenn der
  Lieferant das Feld nicht mehr sendet. Deklariere das Feld so, wie es wirklich geliefert wird:
  immer geliefert heißt Pflichtfeld ohne Rückfall, bedingt geliefert heißt optional mit
  sichtbarer Behandlung.
- **Genau eines** prüft null und mehrere. Dann wird das Element so genommen, dass die Annahme
  sichtbar bleibt (`findUniqueOrThrow`, Längenprüfung vor dem Zugriff), nie still `[0]` oder
  `findFirst`. Das gilt für Invarianten, die unser eigener Code oder unsere Daten garantieren.
- **Eingabe wird gemeldet, nicht geworfen.** Code, der fremde Eingabe liest (Request-Body,
  Upload, Datei), lässt eine kaputte Form nicht als Ausnahme entkommen. Das wäre ein 500 für
  den Fehler des Aufrufers. Er antwortet mit 400.
- **Billige Prüfung vor teurer Arbeit.** Fremde Eingabe wird an dem abgelehnt, was billig zu
  messen ist (Länge, Anzahl, Typ), bevor sie dekodiert, geparst oder kopiert wird.
- **Ein Wächter muss für den Fall erreichbar sein, den seine Meldung nennt.**
  `JSON.parse(text).name ?? fail('kein Name')` feuert nie für kaputtes JSON: `JSON.parse` wirft
  vorher. Stelle die rohe Frage und wirf aus diesem Zweig.
- Pflicht-Konfiguration wird beim Start geprüft, nicht beim ersten Gebrauch.
- **Ein Schreibbefehl ohne Filter ist ein Schreibbefehl auf alles.** Ein fehlender Parameter
  wird abgelehnt. Er wird nicht zu "alle Zeilen".
- **Scheitere am Element, nicht an der ganzen Antwort.** Ein Lesezugriff, der viele unabhängige
  Elemente sammelt (Liste, Suche, Übersicht), scheitert nicht als Ganzes, weil eines nicht
  lesbar ist. Das Element wird übersprungen, mit einer Warnung, die es nennt. Ein Test deckt
  das ab. Eine gebrochene Invariante der eigenen Daten wirft weiterhin.
- **Prüfe an der Quelle, einmal.** Vor einer neuen Prüfung nach einem Aufruf: Lies den
  Aufgerufenen bis dorthin, wo der Wert entsteht. Darf der Erzeuger den Wert gar nicht liefern,
  wird der Erzeuger repariert. Eine Prüfung in einem Aufrufer lässt alle anderen kaputt.
  Lehnt ein späterer Schritt den Wert schon ab, kommt keine zweite Prüfung dazu.
- Ein Kommentar, der sagt, was ein anderes Bauteil liefert, ist eine Behauptung. Prüfe sie
  dort, oder lösche sie.

## Fehler- und Logmeldungen

Wohin eine Meldung geht (Log, Antwort an den Client), regelt das Repo. Diese Regeln gelten für
den Inhalt.

- Die Meldung nennt die Bedingung, die der Code geprüft hat, mit den Werten, die sie verfehlt
  haben. Ein Leser hält Bedingung und Meldung nebeneinander.
- Die Meldung beschreibt den Schritt, der gescheitert ist, nicht die Anfrage. Nenne jede
  Eingabe dieses Schritts, vor allem Werte, die der Code selbst hergeleitet hat (gelesen,
  berechnet, ausgewählt). Dazu die Id, die der Aufrufer gesendet hat.
- Nie Geheimnisse, Tokens oder Personendaten. Nutzlast als Id oder Anzahl.
- Eine Bedingung, eine Meldung. Zwei Zweige mit demselben Text verbergen, welcher es war.
- Eine Meldung in einem `catch` nennt, was das `catch` fängt, nicht die eine Ursache, die der
  Autor im Kopf hatte.
- Hinter einer Zugriffsgrenze (Rolle, Mandant, Recht) nennt eine Meldung an den Aufrufer nur,
  was der Aufrufer sehen darf. Fremde Ids werden zu einer Anzahl. Eine neue Grenze macht die
  bestehenden Meldungen zum Teil der Änderung.

## Kommentare

Der Code sagt, was er tut. Ein Kommentar ist für das, was der Code nicht sagen kann: ein nicht
offensichtliches Warum (eine Einschränkung, eine Falle, der Grund gegen die einfachere Lösung).

- Keine Geschichte im Code: kein Datum, kein "war", "vorher", "nach dem Review". Das gehört in
  den Commit und in die Doku des Repos.
- Ein Warum-Kommentar darf mit einem Verweis auf das Ticket enden. Er nennt das Warum trotzdem
  selbst. Ein Kommentar, der nur aus einer Id besteht, ist keiner.
- Kein Kommentar, der den Code oder den Namen wiederholt.
- Ein Kommentar, der erklärt, was ein Block tut, heißt: Block in eine Funktion mit diesem Namen.
- Ein Kommentar ist dort wahr, wo er steht. Ändert sich die Zeile, ändert sich der Kommentar.

## Trennung

- Eine Datenstruktur, ein Zweck. Anzeige-Komfort (Link, Anzeigetext, formatierter Betrag) wird
  dort gebaut, wo er gezeigt wird. Er wird nicht in den Daten gespeichert.
- Konfiguration reist nicht auf einem Instanz-Objekt mit. Sie wird über ihre Quelle gelesen.
- Interne Ids bleiben innen. Eine Schnittstelle nach außen nennt Dinge mit der Id, die sie
  dort schon haben.
- Identität kommt aus der geprüften Sitzung, nie aus dem Body. Rechte, die jemand entziehen
  kann, werden dort gelesen, wo sie entzogen werden.
- Jedes Feld einer Antwort hat einen Leser, der es braucht. "Könnte nützlich sein" ist keine
  Anforderung. Später ergänzen ist verträglich, entfernen bricht Aufrufer.

## HTTP-Schnittstellen: Statuscodes und Fehler

Gilt für jede HTTP-API, egal mit welchem Framework.

1. **Jeder Code, den eine Operation liefern kann, ist beabsichtigt.** Gehe den Codepfad ab,
   nicht die Erinnerung: jedes `throw`, jede frühe Antwort, die Zugriffsprüfung, die Middleware.
2. **Ein Code, eine Bedeutung, in der ganzen API.**

| Code | Bedeutet | Nicht für |
|---|---|---|
| 200 | erledigt, der Body ist das Ergebnis | Fehler in einem 200-Body |
| 201 | angelegt | eine Änderung |
| 204 | erledigt, kein Body | ein Lesen, das nichts fand (das ist 404) |
| 400 | die Anfrage selbst ist ungültig, beurteilt ohne gespeicherten Zustand | eine Regel gegen gespeicherte Daten |
| 401 | keine oder ungültige Anmeldung | "angemeldet, aber nicht erlaubt" |
| 403 | angemeldet, nicht erlaubt | eine Ressource, die es nicht gibt |
| 404 | die adressierte Ressource gibt es nicht | eine leere Liste (das ist 200 mit `[]`) |
| 409 | gültige Anfrage, kollidiert mit dem jetzigen Zustand (gibt es schon, Status erlaubt es nicht) | kaputte Eingabe |
| 429 | Limit erreicht | |
| 500 | unerwarteter Fehler | jede Bedingung, die der Code absichtlich prüft |

   Faustregel: Ist die Anfrage in sich falsch (400), oder falsch gegen das, was jetzt
   gespeichert ist (409)? Gibt es die Ressource nicht (404), oder darf der Aufrufer sie nicht
   sehen (403)?
3. **Der Code beschreibt die Anfrage, nicht was danach scheiterte.** Hat die Operation getan,
   was verlangt war, und ein Folgeschritt scheitert (Mail, Benachrichtigung), ist die Antwort
   2xx mit dem Fehler des Folgeschritts im Body. Ein 4xx sagt "nichts passiert, Anfrage
   korrigieren". Der Aufrufer sendet dann neu und verdoppelt die Wirkung.
4. **Ein Fehlerformat je API**, das bestehende des Repos. Nie Stacktrace, SQL, Serverpfad,
   Geheimnis oder Personendaten im Body.
5. **Wiederholung ist entworfen.** Eine wiederholte Anlage antwortet entweder mit 409 oder
   liefert das Bestehende. Ein Client, der wiederholen kann (Offline-Sync, Doppelklick),
   braucht eine Antwort, an der er "schon von mir gebucht" von "Konflikt" unterscheidet.
6. **Einen Code ändern bricht Aufrufer.** Suche jeden Aufrufer, der auf den Code verzweigt,
   bevor eine Bedingung von 400 auf 409 wandert.
7. **Teste es.** Jeder Code, den die Änderung einführt, bekommt einen Test, der ihn auslöst
   und Status und Body prüft.

## Auf einem bestehenden Mechanismus aufbauen

Bevor ein Feature sich auf etwas Bestehendes verlässt (Spalte, Flag, Schlüssel, Nachricht,
Konvention), wird geprüft, ob es garantiert, was das Feature braucht. "Ist schon da" ist eine
Annahme, kein Entwurf. Beantworte vor dem Code:

1. Wer schreibt den Wert, und wo? Finde jeden Schreiber des *Feldes* (grep nach dem Feld, nicht
   nach den Aufrufern eines Helfers).
2. Wer liest ihn, und was nimmt er an?
3. Kann er sich in der Zeit ändern, auf die das Feature baut, und wer kann ihn ändern?
4. Wofür wurde er gebaut, und passt diese Nutzung?
5. Wenn er driften kann: reservieren (Überschreiben ablehnen) oder einen eigenen Mechanismus.

Ein Wert, der kopiert wird, ist mehrere Werte (Cache, Schnappschuss in einer Nachricht, Token
mit eingebetteten Rechten). Beantworte die fünf Fragen je Kopie: Wann erreicht eine Änderung
die anderen Kopien?

Wer eine synchrone Wirkung durch eine Warteschlange ersetzt, liefert den Auslöser im selben
Commit mit. Es gibt keinen Unit-Test für "diese Funktion hat einen Aufrufer".

### Erweitern: jeder Leser lernt die neue Bedeutung

Eine Änderung, die einem bestehenden Format, Vertrag oder Schema eine neue Bedeutung gibt
(neuer Schlüssel, neuer Wert, ein Feld, das jetzt fehlen darf), ist erst fertig, wenn jeder
Leser sie versteht. Auch Leser außerhalb des Diffs.

- Suche nach den bestehenden Schlüsseln des Formats (den Nachbarn des neuen), nicht nur nach
  dem neuen. Den liest noch niemand.
- Eine neue *Form* eines bestehenden Werts zählt auch. Lies erst, wie die Leser "leer" oder
  "fehlt" heute darstellen, und nimm diese Form.
- Eine engere Antwort zählt auch: Eine Liste, die nur noch den Teil des Aufrufers enthält,
  bedeutet für jeden Leser etwas Neues, der daraus "genau einer" oder "keiner" ableitet.
- Ein neuer Erzeuger zählt auch: Die Stellen, die Erzeuger aufzählen oder nach Typ filtern
  (Auswahllisten, Prüfregeln), lernen ihn mit.
- Müssen zwei Seiten dasselbe entscheiden (Client und Server), entscheidet jede Seite es in
  einem Helfer, und beide werden gegen dieselben Fälle getestet. Eine Regel, die nur im
  Browser gilt, gilt nicht.

### Ein Grenzwert gilt für die ganze Strecke

Ein Größenlimit (je Datei, je Anfrage, je Nachricht) wird für jede Station entworfen, die die
Daten passieren: Client, Proxy, Server, Datenbankspalte, jeder Dienst dahinter. Der Client
erzwingt das kleinste mit einer lesbaren Meldung. Sonst bestimmt die erste Station, die
ablehnt, was der Nutzer sieht.

## Tests

Die Testregeln des Repos stehen in `CLAUDE.md` und gehen vor. Allgemein gilt:

- Eine Verhaltensänderung kommt mit ihrem Test, im selben Commit.
- Ein Test muss rot werden können. Wer einen Fehler behebt, baut ihn einmal wieder ein und
  sieht den neuen Test scheitern.
- Prüfe die Wirkung, nicht nur den Statuscode: die Argumente der Schreibzugriffe, die
  Reihenfolge, den gespeicherten Wert.
- Ein Ersatz (Mock) verhält sich wie das echte Bauteil: gleiche Typen, kein Zustand, den das
  echte nie liefert. Ein Mock, der sich anders verhält, bestätigt die falsche Annahme.
- Ein gelöschter Test: Ist das Verhalten, das er geprüft hat, noch verlangt? Dann wird es in
  dem Schritt getestet, der jetzt entscheidet.
- **Entscheide die Testebenen vor dem Code.** Jeder neue oder geänderte Zweig bekommt einen
  Unit-Test. Was über Schichten geht (Seite, Route, Datenbank), braucht zusätzlich einen Test
  an dieser Naht, wenn das Repo einen dafür hat. Eine ausgelassene Ebene wird mit Grund genannt.
- **Ein Test beweist nur, was er ausführt.** Liegt das Verhalten, das sein Name behauptet, in
  einem Bauteil, das der Test ersetzt, beweist er darüber nichts. Teste dort, wo die
  Entscheidung fällt, oder nenne sie als ungetestet.
- **Eine neue Bedeutung in einem Format wird an jedem Leser getestet**, nicht nur am Parser
  oder Validator, der sie annimmt.
- **Jeder Fall, den die Änderung nennt, wird getestet.** Zählt die Beschreibung oder der Code
  Fälle auf (Rollen, Status, Zweige), bekommt jeder einen Test, nicht eine Stichprobe.
