# Wiederholung des HTML-Tag-Piloten mit Qwen und Gemma

72 neue, erfolgreiche Modellantworten auf denselben drei Seiten wie im [Llama-Pilot](2026-12-07-html-tag-pilot.md). [Qwen-Rohdaten](2026-12-07-html-tag-qwen.json) · [Gemma-Rohdaten](2026-12-07-html-tag-gemma.json).

| Modell | Geprüfte HTML-Paare | Andere Antwort | Andere Wertung | Gleiche Tokenzahl |
| --- | ---: | ---: | ---: | ---: |
| Llama 3.1 8B | 18 | 0 | 0 | 18 |
| Qwen2.5 3B | 18 | 3 | 0 | 18 |
| Gemma 3 4B | 18 | 1 | 1 | 18 |

## Treffer je Bedingung

Zellen: richtig/gültig. Elementlabel und Aktionstyp werden getrennt bewertet.

| Modell | Bedingung | Elementlabel | Aktionstyp |
| --- | --- | ---: | ---: |
| Llama 3.1 8B | HTML-Basis | 0/3 | 1/3 |
| Llama 3.1 8B | Steuerelemente maskiert | 0/3 | 1/3 |
| Llama 3.1 8B | Links maskiert | 0/3 | 1/3 |
| Llama 3.1 8B | Container maskiert | 0/3 | 1/3 |
| Llama 3.1 8B | Nur Frage | 0/3 | 0/3 |
| Llama 3.1 8B | ARIA (vollständig) | 0/3 | 1/3 |
| Qwen2.5 3B | HTML-Basis | 0/3 | 1/3 |
| Qwen2.5 3B | Steuerelemente maskiert | 0/3 | 1/3 |
| Qwen2.5 3B | Links maskiert | 0/3 | 1/3 |
| Qwen2.5 3B | Container maskiert | 0/3 | 1/3 |
| Qwen2.5 3B | Nur Frage | 0/3 | 1/3 |
| Qwen2.5 3B | ARIA (vollständig) | 0/3 | 0/3 |
| Gemma 3 4B | HTML-Basis | 1/3 | 1/3 |
| Gemma 3 4B | Steuerelemente maskiert | 2/3 | 1/3 |
| Gemma 3 4B | Links maskiert | 1/3 | 1/3 |
| Gemma 3 4B | Container maskiert | 1/3 | 1/3 |
| Gemma 3 4B | Nur Frage | 0/3 | 1/3 |
| Gemma 3 4B | ARIA (vollständig) | 0/3 | 1/3 |

## Geänderte Antworten in den HTML-Paaren

| Modell | Fall | Aufgabe | Maskiert | Erwartet | HTML-Basis | Maskierte Variante |
| --- | --- | --- | --- | --- | --- | --- |
| Qwen2.5 3B | CarGurus | Elementlabel | Steuerelemente maskiert | Finance | loan-calculator | Loan Calculator |
| Qwen2.5 3B | CarGurus | Aktionstyp | Steuerelemente maskiert | HOVER | CLICK | SELECT |
| Qwen2.5 3B | Menards | Elementlabel | Links maskiert | Departments | Search | 58801 |
| Gemma 3 4B | Menards | Elementlabel | Steuerelemente maskiert | Departments | Search | Departments ✓ |

**Kontrollwiederholung (Gemma, Menards):** dieselben zwei Prompts mit Neustart des Modells und umgekehrter Reihenfolge (Maskierung zuerst). Steuerelemente maskiert: „Departments“ wie zuvor; HTML-Basis: „Search“ wie zuvor. Beide Eingaben wurden vollständig verarbeitet.

## Kontrolle und Aussagegrenzen

- Geprüft: dieselben 36 Prompt-Prüfsummen pro Modell wie im Llama-Lauf, dieselbe Auswertungsregel, 8.192 Kontext, Temperatur 0, Seed 42 und maximal 64 Antworttokens. Pro Modell gilt dessen Ollama-Chatvorlage. Die beiden Fragen pro Seitenvariante wurden für schnellere Verarbeitung nacheinander gestellt; jede Anfrage war ein neuer Chat.
- Nur die gepaarten HTML-Vergleiche ändern jeweils eine Tag-Gruppe im gleichen Ausschnitt. Vollständiges ARIA und die Frage ohne Seitentext sind Zusatzvergleiche. Drei ausgewählte Seiten bleiben eine kleine Stichprobe, und die Modelle unterscheiden sich gleichzeitig in Familie, Größe und Chatvorlage.
- Qwen2.5 3B: keine Eingabekürzung laut abgeglichenen Serverlogs. 1 technischer Fehlversuch; Versuche und Wiederholungen sind in den Rohdaten vermerkt.
- Gemma 3 4B: keine Eingabekürzung laut abgeglichenen Serverlogs. 5 technische Fehlversuche; Versuche und Wiederholungen sind in den Rohdaten vermerkt.

**Einordnung:** Mindestens ein Modell reagierte bei einzelnen Aufgaben auf die Maskierung. Das belegt einen fallbezogenen Tag-Effekt, aber keinen allgemeinen HTML-Vorteil gegenüber ARIA.

Für einen belastbareren Folgetest: nach Zielrolle und Aktionstyp geschichtete Stichprobe, jeweils nur einen Tag-Namen maskieren und die Ergebnisse weiterhin paarweise pro Aufgabe zählen. Die Richtung eines Einzelbeispiels nicht auf alle Seiten übertragen.

## Reproduzieren

Mit Ollama lokal beide offiziellen Modell-Tags bereitstellen. Je Modell genau eine neue Ergebnisdatei wählen. Die Dateien mit den früheren Llama-Ergebnissen bleiben unverändert.

```bash
node scripts/run-html-tag-model-followup.js configs/mind2web-html-tags.json qwen2.5:3b docs/experiments/2026-12-07-html-tag-pilot.json qwen-results.json
node scripts/run-html-tag-model-followup.js configs/mind2web-html-tags.json gemma3:4b docs/experiments/2026-12-07-html-tag-pilot.json gemma-results.json
```
