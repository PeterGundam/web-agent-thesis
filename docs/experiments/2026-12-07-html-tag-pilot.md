# Mind2Web: Pilot zum Einfluss von HTML-Tag-Namen

Echter Lauf mit Llama 3.1 8B auf drei gespeicherten Shopping-Fällen. Softwarestand: [ce16ee1](https://github.com/PeterGundam/web-agent-thesis/commit/ce16ee128fc4857dcf2a853cf27df4c749c615ee). 36 von 36 Modellanfragen erfolgreich abgeschlossen.

In 18 gepaarten HTML-Vergleichen änderte sich der Antworttext 0-mal und die Bewertung 0-mal. Für diese Fälle erklären die untersuchten Tag-Gruppen keinen Treffervorteil.
[Rohdaten mit Antworttexten und Kontextprüfung](2026-12-07-html-tag-pilot.json).


| Bedingung | Elementlabel | Aktionstyp |
| --- | ---: | ---: |
| HTML-Basis | 0/3 | 1/3 |
| Steuerelemente maskiert | 0/3 | 1/3 |
| Links maskiert | 0/3 | 1/3 |
| Container maskiert | 0/3 | 1/3 |
| Nur Frage | 0/3 | 0/3 |
| ARIA (vollständig) | 0/3 | 1/3 |

## Gepaarte Veränderungen gegenüber der HTML-Basis

| Aufgabe | Maskierte Gruppe | Nur Basis richtig | Nur Variante richtig | Beide richtig | Beide falsch | Ausgeschlossen |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Elementlabel | Steuerelemente maskiert | 0 | 0 | 0 | 3 | 0 |
| Elementlabel | Links maskiert | 0 | 0 | 0 | 3 | 0 |
| Elementlabel | Container maskiert | 0 | 0 | 0 | 3 | 0 |
| Aktionstyp | Steuerelemente maskiert | 0 | 0 | 1 | 2 | 0 |
| Aktionstyp | Links maskiert | 0 | 0 | 1 | 2 | 0 |
| Aktionstyp | Container maskiert | 0 | 0 | 1 | 2 | 0 |

## Antworten je Fall

| Fall | Aufgabe | Erwartet | HTML-Basis | Steuerelemente maskiert | Links maskiert | Container maskiert | Nur Frage | ARIA (vollständig) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Menards | Elementlabel | Departments | Search | Search | Search | Search | Search | Smart Electrician 3200 Lumen 46" LED Shop Light |
| Menards | Aktionstyp | HOVER | CLICK | CLICK | CLICK | CLICK | SELECT | CLICK |
| IKEA | Elementlabel | Products | Search | Search | Search | Search | $20 | Under $20 |
| IKEA | Aktionstyp | CLICK | CLICK ✓ | CLICK ✓ | CLICK ✓ | CLICK ✓ | SELECT | CLICK ✓ |
| CarGurus | Elementlabel | Finance | Loan Calculator | Loan Calculator | Loan Calculator | Loan Calculator | Form | Loan Calculator |
| CarGurus | Aktionstyp | HOVER | CLICK | CLICK | CLICK | CLICK | CLICK | SELECT |

Der erste Lauf enthielt 2 API-Fehler. Betroffene Fragen wurden mit identischer Eingabe, Modellversion und Parametern erneut gestellt; die ursprünglichen Fehler sind in den JSON-Daten vermerkt.

## Methode und Grenzen

- Fixiert: dieselben Fragen, Auswertungsregeln und Modellspezifikationen. In den HTML-Varianten ändern sich nur die ausgewählten Tag-Namen; Text, beibehaltene Attribute und Reihenfolge bleiben gleich. Die Anzahl der Tokens darf sich durch die Umbenennung ändern. In diesem Lauf waren sie in 18/18 gepaarten HTML-Vergleichen gleich.
- Der HTML-Ausschnitt ist höchstens 3500 Bytes lang. ARIA stammt aus der vollständigen gespeicherten Seite und dient als Orientierung, nicht als Kontrolle mit identischem Ausschnitt.
- Ollama 0.40.21, lokaler CPU-Lauf, Kontext 8.192, Temperatur 0, Seed 42. Gemessene Prompt-Tokens: 77 bis 6897. Die Serverlogs bestätigen das eingestellte Kontextfenster und keine Kürzung für alle gewerteten Anfragen.
- Drei gezielt ausgewählte Fälle sind kein Nachweis eines allgemeinen HTML-Vorteils. Die Fälle umfassen zwei HOVER- und eine CLICK-Aufgabe. Die historische 979er-Auswertung wurde weder verändert noch repliziert.

