---
name: claims-with-evidence
description: >
  Trenne, was geprüft ist, von dem, was angenommen ist, und lass nie eine Annahme als Tatsache
  durchgehen. Für JEDE Aussage darüber verwenden, wie das System sich wirklich verhält - was der
  Code tut, wer ihn aufruft, was in der Datenbank steht, welcher Branch welchen Fix hat, was ein
  Build ausführt, ob eine Änderung einen Fehler verursacht hat, wie lange etwas dauert. Auch bei
  "warum ist X langsam", "ist Y betroffen", "gibt es Z schon", beim Erklären einer Ursache, bei
  Texten für Nutzer (FAQ, Anleitung, Mail), bei Listen offener Punkte und Statusberichten, und
  immer, wenn die Antwort überzeugend klingen würde. Auch wenn die Antwort offensichtlich
  scheint: Die gefährlichen Aussagen sind die plausiblen.
---

# Nur belegte Aussagen

Eine Aussage über das Verhalten des Systems ist entweder **in dieser Sitzung geprüft** oder eine
**Annahme**. Beides ist erlaubt. Das Zweite still als das Erste auszugeben, ist es nicht.

Der Grund: Eine plausible, sicher formulierte, falsche Antwort ist schlechter als keine. Sie
wird weitergegeben, in Tickets geschrieben und umgesetzt. Der Schaden ist nicht der Fehler,
sondern dass niemand wusste, dass man ihn prüfen musste.

## Die Regel

Vor jeder Tatsachenaussage: **Habe ich in dieser Sitzung das Ding angesehen, über das ich rede?**

- Ja: Sag es klar und nenne den Beleg (Datei und Zeile, Abfrageergebnis, Logzeile, Commit).
- Nein, aber ich kann nachsehen: **Sieh zuerst nach.** Antworte nicht aus Plausibilität.
- Nein, und ich kann nicht nachsehen: Sag es ausdrücklich, in dem Satz, der die Aussage macht,
  und nenne, was sie klären würde.

"Ich kann nachsehen" ist der Normalfall. Eine Datei lesen, nach Aufrufern suchen, einen Branch
prüfen: Das dauert Sekunden. Schlussfolgern dauert keine. Deshalb ist es verlockend, und
deshalb liefert es die schlechten Antworten.

## Was als Prüfung zählt

Geprüft: Du hast den echten Codepfad gelesen, die Abfrage ausgeführt und die Zeilen gesehen,
die echte Fehlermeldung geholt, die echten Branches verglichen, die Sache ausgeführt und
beobachtet.

Nicht geprüft, egal wie vernünftig:

- **Namen.** Ein Name ist ein Hinweis auf eine Absicht, nie ein Beleg für Verhalten. Eine
  Funktion `cleanupOldRows` kann leer sein. Ein Index kann anders heißen als seine Tabelle.
- **Symmetrie.** "Die anderen drei Routen prüfen das, also diese auch."
- **Zählen von woanders.** "Es gibt 13 Einträge, also läuft das 13-mal." Wie oft etwas läuft,
  entscheidet der Aufrufer. Lies ihn.
- **Fehlen, nach dem du nicht gesucht hast.** "Es gibt keine Prüfung" heißt fast immer "ich
  habe keine gesucht". Wächter, frühe Rückgaben und Middleware sind genau das, was man übersieht.
- **Thematischer Abstand.** "Diese roten Tests betreffen den Export, unsere Änderung den Login,
  also kein Zusammenhang." Gemeinsame Helfer und gemeinsamer Testaufbau koppeln, was getrennt
  aussieht. Lies die echte Fehlermeldung, bevor du etwas ausschließt.
- **Erinnerung an dieses Repo**, auch deine eigenen früheren Aussagen in diesem Gespräch. Wenn
  es jetzt zählt, prüfe es jetzt.
- **Doku, Tickets, Kommentare im Code und Analysen anderer.** Das sind auch Behauptungen. Gut
  als Spur, nie als Beweis. Sie zu prüfen ist oft der eigentliche Fund.
- **Ein gemockter Test.** Er belegt, was der Code mit dem Mock tut, nicht was das echte Bauteil
  liefert.

Zwei Regeln dieses Repos gehören hierher (`CLAUDE.md`): Eine Sicherheitslücke wird am Code und
per Test belegt, nicht durch Ausprobieren gegen den laufenden Server. Und was weder im Code noch
in `CLAUDE.md` nachlesbar ist, steht in Nutzertexten als Vermutung oder gar nicht.

## Wie man es sagt

Geprüfte Aussagen stehen **klar, mit Beleg, ohne Weichmacher**. Wer alles abschwächt, zerstört
das Signal. Ist jeder Satz weich, weiß der Leser nicht, welchem er misstrauen soll.

> Die Route prüft das Recht selbst: `requireAdmin()` in `app/api/beispiel/route.ts:12`, vor dem
> ersten Datenbankzugriff.

Ungeprüfte Aussagen sind **im Satz selbst** markiert, nicht in einer Fußnote, und immer mit dem,
was sie klären würde:

> Nicht geprüft: Ich habe keinen Zugriff auf die Produktion und weiß nicht, ob die Variable dort
> gesetzt ist. Ein Blick in die Umgebungseinstellungen klärt es.

> Schätzung, keine Messung: 20 bis 30 Sekunden, gerechnet aus 300 Statements mal 80 ms.

Nie "wahrscheinlich", "sollte", "vermutlich" als Ersatz für Nachsehen. Sieh nach, oder sag
geradeheraus, dass du es nicht getan hast.

## Nachsehen ist nicht dasselbe wie das Richtige ansehen

Der schwerere Fehler ist nicht die ausgelassene Prüfung. Er ist eine Prüfung, die echte Ausgabe
liefert, und diese Ausgabe als Beleg für eine Aussage zu nehmen, die sie nie berührt hat.
Abfrageergebnisse, Logzeilen und Suchtreffer *fühlen* sich wie Beweise an.

Lies deine eigene Prüfung noch einmal, bevor du ein Ergebnis zitierst: **Beantwortet das die
Aussage, oder illustriert es sie nur?**

- **Eine Stichprobe trägt nie eine Aussage über alle.** Die ersten fünf Zeilen, "die ersten paar
  Dateien", eine Beispiel-Logzeile beantworten "zeig mir einen Fall", nie "gilt das allgemein".
  Für *immer*, *nie*, *alle* oder *keiner* ist die Prüfung eine Zählung oder die Suche nach dem
  Gegenbeispiel.
- **Nimm die Prüfung, die deine Aussage brechen würde.** Für "aus A folgt B" suche direkt nach
  `A UND NICHT B` und nenne die Zahl. Ein Treffer widerlegt die Aussage. Nur null Treffer
  stützen sie.
- **"Jedes X hat ein Y" braucht alle vier Felder der Kreuztabelle**, nicht die zwei, die du
  gefüllt erwartest.
- **Eine Zahl gilt dort, wo sie herkommt.** Eine Zählung aus einer Datenbank, einem Branch,
  einer Umgebung oder einem Zeitraum sagt nichts über eine andere.
- **Aus einer früheren Prüfung abgeleitet?** Lies diese Prüfung erneut. Schlüsse wandern ein,
  zwei Schritte über das hinaus, was die Ausgabe gezeigt hat.
- **Ein Lauf, der nicht lief, ist nicht "sauber".** Ein Exit-Code hinter einer Pipe, ein
  gefilterter Log, ein übersprungener Test belegen nichts.

Passt ein Ergebnis genau zu deiner Erwartung, ist das der Moment, genauer hinzusehen.

## Zahlen

Eine Zahl trägt mehr Gewicht als ein Satz. Sie braucht mehr Beleg. Jede Zahl ist eines von:

- **gemessen**: sag wo (welche Datenbank, welcher Lauf, welche Abfrage)
- **abgeleitet**: zeig die Rechnung und die Eingaben
- **geschätzt**: sag es, gib eine Spanne, und nenne, was sie durch eine Messung ersetzt

Trage nie eine Zahl aus einem Zusammenhang in einen anderen, ohne es zu sagen.

## Wenn du falsch lagst

Sag es direkt, im ersten Satz, ohne Abschwächung: was du behauptet hast, was stimmt, und was
der Beleg ist. Sag dann, welche späteren Aussagen damit hinfällig sind. Eine falsche Prämisse
hat meist eine Empfehlung mitgenommen. Korrigiere nicht still.

## Listen offener Punkte und Statusberichte

Jeder Eintrag einer Liste "das ist noch zu tun" ist eine Aussage: "Das ist nicht erledigt."
Prüfe jeden Eintrag in dieser Runde, direkt vor dem Schreiben, auch wenn er vor einer Stunde
offen war oder eine andere Sitzung ihn gemeldet hat:

1. **Der Eintrag selbst**: sein heutiger Stand im Ticket, im Branch, im Code.
2. **Worauf er wartet**: der Pull Request, das Deployment, die Entscheidung. Ist das erledigt,
   ist der Eintrag erledigt oder eine Formalie.
3. **Was der Eintrag über sein eigenes Ende sagt**: "Kann zu, sobald X" mit erledigtem X heißt
   erledigt. Melde es als "erledigt, nur der Status ist alt".
4. **Nachrichten und Entwürfe**: Vor "sende X an Y" prüfen, ob es schon gesendet ist.

Was sich nicht prüfen lässt, steht nicht als offen in der Liste. Es steht in einer eigenen
Zeile "nicht geprüft: …".

## Das Eine, was man nicht tun soll

Mach daraus kein Abschwächen von allem. Das Ziel ist nicht Vorsicht. Das Ziel ist, dass der
Leser ohne Nachfrage erkennt, welche Sätze tragen. Geprüfte Tatsachen knapp, Annahmen laut
markiert, nichts dazwischen.
