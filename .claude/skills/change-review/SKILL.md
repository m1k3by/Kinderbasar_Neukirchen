---
name: change-review
description: >
  Eine fertige Änderung prüfen, bevor sie die Maschine verlässt: mechanischer Lauf (Lint, Typen,
  Tests, Pakete), jeden Hunk in seiner ganzen Datei lesen, die Änderung als Ganzes, ein zweiter
  Leser ohne Vorwissen, dann die Regel-Checkliste. IMMER verwenden, wenn Code-Änderungen fertig
  sind - vor "fertig", vor der Commit-Message, vor einem Pull Request - nach dem Einarbeiten von
  Review-Kommentaren (der Fix ist eine neue Änderung) und wenn der Nutzer um Prüfung, Review
  oder einen zweiten Blick bittet. Gilt für jede Sprache, auch für reine Test- oder
  Konfigurationsänderungen.
---

# Änderung prüfen

Der Autor liest den Diff als "was ich meinte". Der Reviewer liest ihn als "was dort steht".
Dieser Skill ist das Lesen des Reviewers, vom Autor selbst gemacht, bevor ein anderer Zeit
damit verbringt. Er läuft, wenn der Code funktioniert und die Tests grün sind.

Die Regeln, gegen die geprüft wird, stehen im Skill `code-rules` und in `CLAUDE.md`. Lade
`code-rules`, wenn er in dieser Sitzung noch nicht geladen ist.

## 1. Umfang und Absicht

- Basis: der Branch, in den die Änderung geht. `git merge-base HEAD origin/<ziel>`, vorher
  `git fetch`, wenn die Referenz alt ist.
- Diff: alles seit der Basis, committet oder nicht, dazu die unversionierten Dateien
  (`git diff <merge-base>`, `git status --short`).
- Absicht: ein Satz, was nach der Änderung wahr sein muss. Quelle ist das Ticket oder die
  Anfrage des Nutzers. Ohne Absicht wird gefragt. Ein Review gegen eine geratene Absicht
  beweist nichts.
- Jede Datei in der Liste gehört zur Absicht. Eine Datei, die nicht dazugehört (Testausgabe,
  lokale Env-Datei, generierte Datei, ein verirrter Formatter-Lauf), ist der erste Befund.
- Geprüft werden hinzugefügte und geänderte Zeilen. Unberührter Altcode ist nur dann im Umfang,
  wenn die Änderung ihn falsch macht (ein Aufrufer einer umbenannten Funktion, eine Meldung,
  deren Bedingung gewandert ist).
- Nach einer Review-Runde: nur das Delta seit dem letzten geprüften Stand, plus jede Stelle,
  die das Delta berührt.

## 2. Mechanischer Lauf zuerst

Allgemeine Regel, für jede Sprache:

- Führe Lint, Typprüfung, Tests und Paket-Audit des Repos aus. Die Befehle stehen in
  `CLAUDE.md`, sonst in `README`, den Paket-Skripten oder der CI-Konfiguration.
- Ungefilterte Ausgabe. Kein `grep error`, keine Pipe, die den Exit-Code verschluckt. Leite in
  eine Datei um und lies die Datei.
- Jede Warnung in einer geänderten Datei ist ein Befund: behoben oder mit einem Satz begründet.
  "War vorher schon da" wird am Stand davor belegt, nicht behauptet.
- Ein Paket mit einer Meldung der Stufe hoch oder kritisch ist ein Befund, auch wenn der Diff
  es nicht berührt.
- Ein Werkzeug, das nicht lief, wird als "nicht gelaufen" berichtet, nie als "sauber".

Dieses Repo (Details und Gründe in `CLAUDE.md`):

| Schritt | Befehl | Hinweis |
|---|---|---|
| Lint | `npx eslint <geänderte Dateien> > <datei>` | Nicht `npm run lint` als Maßstab, solange es fremde Kopien mitprüft |
| Typen | `npx tsc --noEmit > <datei>` | |
| Tests | `npx vitest run <betroffene Testdateien> > <datei>`, am Ende `npm run test:coverage` | Schwelle 90 % |
| Pakete | `npm audit --audit-level=high` | |
| Regressionsnachweis | Den behobenen Fehler einmal wieder einbauen, der neue Test wird rot | Pflicht bei jedem Bugfix |

Die Ausgabedateien gehören nicht ins Repo.

Nie als Teil der Prüfung: `npm run build`, der Dev-Server, `prisma db …`, `prisma migrate …`
oder ein anderer Befehl, der die Datenbank aus `.env` erreicht. Was sich nur so prüfen ließe,
wird als "nicht geprüft" berichtet.

Günstige Suchen auf den hinzugefügten Zeilen. Jeder Treffer wird gelesen, nicht automatisch
"behoben":

| Suche nach | Frage |
|---|---|
| `catch {` ohne Inhalt, `catch` nur mit Log | Ausdrücklich "best effort"? Sonst wirft es |
| `?.` gefolgt von einem Rückfall mit `0`, `''`, `[]` | Darf das Feld wirklich fehlen? |
| `[0]`, `findFirst`, `.find(` | Ist genau eines gemeint? Dann die Annahme sichtbar machen |
| `deleteMany(`, `updateMany(` | Steht ein `where` da, und was passiert, wenn dessen Wert fehlt? |
| `as any`, `: any`, `!` nach einem Ausdruck | Welche Prüfung ersetzt das? |
| `result`, `data`, `tmp`, `list`, `items`, `flag`, `check` als neuer Name | `code-rules`, Namen |
| Datum, "vorher", "war", "TODO", "FIXME" in Kommentaren | Geschichte gehört nicht in den Code |
| Template-String mit fremder Eingabe in HTML, SQL oder einem Shell-Befehl | Maskiert oder parametrisiert? |
| Entfernte Zeilen mit `it(` oder `test(` | Ist das geprüfte Verhalten noch verlangt? |
| Neue Schlüssel in Objekten, die das Programm verlassen | Suche einen Nachbarschlüssel im Repo, öffne jeden Leser |

## 3. Jeden Hunk in seiner ganzen Datei lesen

Öffne die ganze Datei, nicht den Hunk. Beantworte je Hunk diese Fragen in dieser Reihenfolge.
Ein "Nein" ist ein Befund.

1. **Gleiches gleich.** Tun die Zeilen darüber, darunter und in Geschwister-Funktionen dieselbe
   Art von Sache? Dann tut die neue Zeile es genauso (Auth, Fehlerantwort, Konfiguration lesen,
   Testaufbau). Zwei Wege nebeneinander brauchen einen Grund, den der Leser sieht.
2. **Kommentare sind dort wahr, wo sie stehen.** Lies den Kommentar, dann nur die Zeilen, an
   denen er steht. Tut der Code, was der Kommentar sagt? Ein bestehender Kommentar, auf den
   sich der neue Code stützt, zählt auch: Eine Grenze einer Version oder eines Dienstes wird
   gegen das geprüft, was heute läuft.
3. **Namen sagen, was der Rumpf tut.** Erst den Rumpf lesen, dann den Namen.
4. **Mitglieder gehören an ihren Ort.** Ein allgemeiner Helfer in einer Fachdatei zieht um,
   oder er ist privat und sein Name sagt, was er liest. Was privat sein kann, ist privat.
5. **Jede Behauptung an einer Grenze ist gedeckt.** Log- und Fehlermeldungen, API-Texte,
   Nutzertexte, README-Zeilen: Jede passt zu dem Pfad, den sie beschreibt.
6. **Jede neue Einstellung ist auslieferbar.** Neue Variable, Option oder Flag: Wo ist der
   Standard? Was passiert, wenn sie leer ist? Wie wird sie je Umgebung gesetzt? Steht das dort,
   wo der Betreiber nachsieht (`.env.example`, README)?
7. **Stille Pfade.** Ein `return`, `null`, leere Liste, `continue`, `catch` oder Rückfallwert:
   Ist der Zweig ein erwartetes Ergebnis, das der Name ankündigt, oder ein verstecktes "kann
   nicht sein"? Versteckte werfen.
8. **Was weg kann.** Welche Zeilen, Parameter, Zweige, Dateien oder Abstraktionen lassen sich
   löschen, zusammenlegen oder durch Code ersetzen, den es im Repo schon gibt? Reihenfolge:
   löschen, wiederverwenden, minimal erweitern, zuletzt eine neue Abstraktion.

## 4. Die Änderung als Ganzes lesen

- Liefert die Summe der Hunks die Absicht aus Schritt 1, und nichts darüber hinaus?
- Aufrufer von allem, was umbenannt oder in der Signatur geändert wurde: angepasst, oder
  still anders?
- Leser jedes Formats, Vertrags oder Schemas, dem die Änderung eine neue Bedeutung gibt: Suche
  im ganzen Repo nach den bestehenden Schlüsseln und öffne jeden Leser, im Diff oder nicht.
- Kann der Nutzer es benutzen? Gehe den Weg des Nutzers einmal ganz: Seite, Anfrage, Antwort,
  Anzeige. Unit-Tests der Teile zeigen nicht, dass die Teile zusammenpassen.
- Verträge, die den Prozess verlassen (HTTP, Spalte, Cookie, gespeicherte Daten im Browser):
  verträglich geändert? Alte Clients, alte Daten, ein Gerät mit altem Stand?
- Tests: Würde jeder neue Test rot, wenn das Verhalten bricht? Ist das geänderte Verhalten
  wirklich geprüft, auch der Fehlerpfad, den die Änderung einführt?
- Verfolge eine Anfrage durch den geänderten Pfad: Wird dieselbe Abfrage zweimal gemacht? Macht
  ein bestehender Pfad jetzt bei jedem Laden einen Aufruf, oder einen je Element? Für
  Datenzugriff gilt der Skill `db-roundtrips`.
- Ein Größenlimit: jede Station mit ihrem Limit, je Element und in Summe. Welche lehnt zuerst
  ab, und was sieht der Nutzer dann?
- Vorab-Autopsie, nur fünf Fragen: Welche plausible Annahme ist falsch? Was, wenn es zweimal
  oder parallel läuft (Doppelklick, zwei Tabs)? Was bei Timeout oder Teilausfall, und wen
  trifft ein kaputtes Element: dieses, oder jeden Leser der ganzen Antwort? Was mit alten Daten?
  Was verbirgt ein `catch`, ein Rückfall oder ein Wiederholversuch? Jede Antwort braucht einen
  Codepfad, sonst ist sie kein Befund.

## 5. Zweiter Leser

Der Autor kann seine eigene Begründung nicht vergessen. Für jede Änderung über einen Einzeiler
hinaus: Starte einen Subagenten mit frischem Kontext. Gib ihm nur den Repo-Pfad, die
Merge-Basis, den Absichtssatz mit dem ganzen Weg des Nutzers, die Dateiliste und die Schritte 3
und 4 als Checkliste. Verlange Befunde als `datei:zeile - was - warum falsch - kleinster Fix`,
je mit der zitierten Belegzeile. Was er nicht an einen erreichbaren Codepfad binden kann, lässt
er weg. Er ändert nichts.

## 6. Checkliste gegen die Regeln

| Regel | Frage an jede hinzugefügte oder geänderte Zeile |
|---|---|
| Namen | Sagt jeder neue Name, was er tut, woher der Wert kommt, was er enthält? Verb-Vertrag? Boolean als Frage? Einheit im Namen? Dasselbe Wort wie sonst im Repo? Verhalten geändert ohne Umbenennung? |
| Laut scheitern | Ein stiller Zweig für "kann nicht sein"? Leeres `catch`? Rückfallwert auf ein Pflichtfeld? Scheitert ein Lesezugriff über viele Elemente als Ganzes an einem? Dupliziert eine neue Prüfung eine spätere, oder gleicht sie einen Wert aus, den der Erzeuger hätte ablehnen müssen? |
| Meldungen | Je Fehler und Log: Sind alle nicht konstanten Eingaben des gescheiterten Schritts genannt, vor allem selbst hergeleitete? Zwei Zweige, derselbe Text? Nennt eine Meldung an den Aufrufer etwas, das er nicht sehen darf? Folgt sie der Konvention des Repos? |
| Kommentare | Geschichte? Wiederholt den Code? Sollte ein Funktionsname sein? |
| Wiederverwendung | Eine neue Konstante, ein Literal oder ein Helfer für etwas, das es schon gibt? Kopiert statt umgezogen? |
| Trennung | Anzeigedaten in einer Datenstruktur? Identität oder Rolle aus dem Body statt aus der Sitzung? |
| Statuscodes | Ist jeder Code, den die Operation liefern kann, beabsichtigt und passt zu seiner Bedeutung im Rest der API (400 gegen 409, 403 gegen 404)? Beschreibt er die Anfrage, nicht einen gescheiterten Folgeschritt? Wurde ein bestehender Code geändert, und wer verzweigt darauf? Ist jeder neue Code durch einen Test ausgelöst? |
| Zugriff | Ruft jede neue Route ihre Zugriffsprüfung selbst auf? Liegen Prüfen und Schreiben hinter derselben Sperre? |
| Bestehender Mechanismus | Stützt sich die Änderung auf ein bestehendes Feld, Flag oder Format? Sind die fünf Fragen aus `code-rules` beantwortet? Gibt sie einem Format eine neue Bedeutung, und kennt jeder Leser sie? Gilt eine Regel nur im Browser? |
| Bestehendes Muster | Behandelt derselbe Pfad schon einen ähnlichen Fall? Dann folgt die Änderung ihm, oder der Bericht sagt, warum nicht. |
| Tests | Je Verhaltensänderung ein Test, der rot werden kann? Führt jeder Test das Verhalten aus, das sein Name behauptet, oder steht ein Ersatz dafür? Liefert ein Ersatz einen Zustand, den das echte Bauteil nie liefert? |
| Unverhandelbar | Geheimnisse, echte Personendaten, Produktivdaten im Diff oder in Testdaten? |

## 7. Widerlegen, dann beheben

Für jeden Befund, eigenen oder fremden, vor dem Handeln:

- Steht er im gezeigten Code, auf einem erreichbaren Pfad, von dieser Änderung eingeführt oder
  verschlimmert?
- Ist er anderswo schon behandelt (Middleware, Validator, Aufrufer, Regel in `CLAUDE.md`)?
- Ist er dieselbe Ursache wie ein anderer Befund? Dann zusammenlegen.
- Ist der Fix der kleinste richtige, ohne neue Komplexität?
- Ändert der Fix Verhalten, wo der Befund Verhalten nennt? "Dieser Wächter feuert nie" wird im
  Codepfad behoben, nicht im Wortlaut der Meldung.
- Deckt der Fix jeden Fall der Entscheidung, nicht nur den genannten? Zähle die Zweige derselben
  Bedingung auf (neu / bestehend, eigen / fremd) und behebe in dem Schritt, den alle passieren.

Die Ausgabe eines Reviewers ist ein Beleg, kein Auftrag. Behalte, was übersteht. Sage in einer
Zeile, warum der Rest wegfällt.

Einteilung:

- **Muss behoben werden**: Eine Regel ist gebrochen, und der Fix folgt dem vereinbarten Entwurf.
  Minimal beheben.
- **Braucht die Entscheidung des Nutzers**: Der Befund öffnet eine Frage zu fachlichem
  Verhalten, Zuständigkeit, Zustand oder einem Vertrag nach außen. Mit Beleg und Optionen
  fragen. Den betroffenen Code bis zur Antwort nicht ändern.
- **Abwägung**: eine lokale Ermessensfrage im vereinbarten Entwurf. Beheben, oder ein Satz,
  warum es bleibt.

Danach: den mechanischen Lauf für die berührten Dateien wiederholen und diesen Skill auf das
Delta der Fixes anwenden. Fixes sind neuer Code.

## 8. Bericht

Kurz, in der Sprache des Nutzers:

- Was behoben wurde, je eine Zeile als `datei:zeile - Regel - was - Fix`.
- Was erwogen und behalten wurde, je ein Satz Grund.
- Was den Nutzer braucht.
- Was gelaufen ist und was nicht: Lint, Typen, Tests, Pakete, je mit dem echten Ergebnis.

Nichts gefunden: eine Zeile, und welche Regeln geprüft wurden. Den Bericht nicht auffüllen.

## 9. Was der Diff nicht zeigen kann

Vor einem Pull Request steht in der Beschreibung, kurz, was davon zutrifft. "Keine" ist auch
eine Antwort.

- **Geprüfte Leser**: Für jedes Feld oder Format mit neuem Wert oder neuer Form: welche Leser
  geöffnet wurden, auch außerhalb des Diffs, und was jeder damit tut.
- **Bewusst nicht enthalten**, und was der Nutzer dafür sieht.
- **Was die Änderung von Daten oder Konfiguration verlangt**, und was passiert, wenn es fehlt.
- **Kosten auf bestehenden Pfaden**: zusätzliche Abfragen je Anfrage oder je Element.
- **Wo getestet**, und was nicht getestet wurde.
