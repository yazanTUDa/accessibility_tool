# Accessibility Audit

CLI-Tool zur automatisierten Prüfung von Webseiten mit axe-core und GenAI. Die gefundenen Probleme werden für vier Fehlerklassen priorisiert. Automatische Ergebnisse ersetzen keine manuelle Barrierefreiheitsprüfung.

## Voraussetzungen

- Node.js 22.12 oder neuer
- Ollama muss separat installiert und gestartet werden.
- Ein in Ollama verfügbares Modell, standardmäßig `gemma2:2b`

## Installation

```bash
npm ci
ollama pull gemma2:2b
```

Der zweite Befehl lädt das Modell herunter, installiert aber nicht Ollama selbst. Ollama muss während des Scans unter `http://localhost:11434` erreichbar sein.

## Verwendung

```bash
npm run scan -- https://example.com
npm run scan -- ./seite.html --html --pdf --csv
npm run scan -- https://example.com --all-rules --model gemma4:e2b
```

Die Modelloption ist `-m` oder `--model` (zum Beispiel `-m gemma4:e2b`); standardmäßig wird `gemma2:2b` verwendet. Das gewählte Modell muss in Ollama verfügbar sein.

Standardmäßig prüft das Tool die Regeln `image-alt`, `label`, `link-name` und `button-name`. Mit `--all-rules` werden alle WCAG-A/AA-Regeln geprüft; die KI priorisiert dennoch nur Befunde aus diesen vier Fehlerklassen. Für die übrigen Befunde werden Fallback-Werte verwendet. Berichte werden im Ordner `reports/` gespeichert. Ohne Ausgabeoption wird nur der JSON-Bericht erzeugt.

## Evaluationsläufe (reports/)

Der Ordner `reports/` enthält die 18 für die Bachelorarbeit ausgewerteten Läufe (3 Testseiten x 2 Modelle x 3 Läufe):

- `w3.org_WAI_demos_bad_before_home_*` (W3C BAD "Before"-Seite)
- `fake-university.com_*` (Fake University)
- `file_Fake-bakery.html_*` (selbst erstellte Seite "Fake Bakery", lokal gescannt)

Dateinamensschema: `<Quelle>_<Datum>_<Uhrzeit>.json` ist der Bericht mit Priorisierung, `..._raw.json` enthält die unveränderten axe-core-Befunde. Das verwendete Modell steht im Feld `metadata.modelUsed`. Die Läufe sind eine Auswahl; fehlgeschlagene und interne Testläufe sind nicht enthalten. Die zugehörigen PDF-Berichte liegen nur für einzelne Läufe vor.
