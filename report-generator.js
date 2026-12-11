// report-generator.js
import puppeteer from 'puppeteer';

// ===== Rule compliance =====
// Number of passed axe-core rules from all tested rules (passed + violated).
export function calculateRuleComplianceRate(passedRules, violatedRules) {
    const total = passedRules + violatedRules;
    if (total === 0) return null;
    return Math.round((passedRules / total) * 100);
}

// ===== Impact level =====
const IMPACT = {
    critical: { label: 'Kritisch', color: '#b71c1c' },
    serious: { label: 'Ernst', color: '#b45309' },
    moderate: { label: 'Mittel', color: '#8a6d00' },
    minor: { label: 'Gering', color: '#1b5e20' }
};

const impactKey = (impact) => (IMPACT[impact] ? impact : 'minor');

// ===== Help functions =====
function esc(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// Only allow http(s) links
function safeUrl(value) {
    try {
        const url = new URL(String(value));
        return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
    } catch {
        return null;
    }
}

function targetText(node) {
    return [].concat(node?.target ?? []).flat(Infinity).join(' ');
}

function linkOrText(url, text) {
    const safe = safeUrl(url);
    return safe ? `<a href="${esc(safe)}">${esc(text)}</a>` : esc(text);
}

function num(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
}

// Priority as 5 points
function priorityDots(score) {
    const value = Math.max(0, Math.min(5, Math.round(num(score))));
    const dots = Array.from({ length: 5 }, (_, i) =>
        `<span class="dot${i < value ? ' on' : ''}"></span>`).join('');
    return `<span class="dots" aria-hidden="true">${dots}</span>
            <span class="prio-text">${esc(Number.isFinite(Number(score)) ? `${value} von 5` : 'k. A.')}</span>`;
}

// Visual diagram for compliance ratio
function donut(rate, color) {
    const r = 54;
    const c = 2 * Math.PI * r;
    const filled = typeof rate === 'number' ? (Math.max(0, Math.min(100, rate)) / 100) * c : 0;
    return `
    <svg class="donut" viewBox="0 0 140 140" role="img" aria-label="${typeof rate === 'number' ? `Regelerfüllung ${rate} Prozent` : 'Regelerfüllung nicht verfügbar'}">
      <circle cx="70" cy="70" r="${r}" fill="none" stroke="#e6e6e3" stroke-width="10"/>
      <circle cx="70" cy="70" r="${r}" fill="none" stroke="${color}" stroke-width="10"
              stroke-linecap="butt" stroke-dasharray="${filled.toFixed(2)} ${c.toFixed(2)}"
              transform="rotate(-90 70 70)"/>
      <text x="70" y="70" text-anchor="middle" dominant-baseline="central"
            font-size="${typeof rate === 'number' ? 28 : 13}" font-weight="700" fill="#111">${typeof rate === 'number' ? `${rate} %` : 'k. A.'}</text>
    </svg>`;
}

// ===== HTML report =====
export function createHtmlReport(data) {
    const { metadata, summary, prioritizedIssues, rawViolations = [] } = data;

    const issues = Array.isArray(prioritizedIssues)
        ? prioritizedIssues
        : prioritizedIssues ? Object.values(prioritizedIssues) : [];

    const counts = {
        critical: num(summary.totalCritical),
        serious: num(summary.totalSerious),
        moderate: num(summary.totalModerate),
        minor: num(summary.totalMinor)
    };
    const totalViolations = Object.values(counts).reduce((a, b) => a + b, 0);

    const rate = summary.ruleComplianceRate;
    const hasRate = typeof rate === 'number';

    const dateText = new Date(metadata.scannedAt).toLocaleString('de-DE', {
        dateStyle: 'long',
        timeStyle: 'short'
    });

    // --- Distribution of errors ---
    const distribution = totalViolations > 0
        ? `<div class="stack" aria-hidden="true">${Object.entries(counts)
            .filter(([, n]) => n > 0)
            .map(([key, n]) => `<span style="width:${(n / totalViolations) * 100}%;background:${IMPACT[key].color}"></span>`)
            .join('')}</div>`
        : '';

    const statsHtml = Object.entries(counts).map(([key, n]) => `
        <li class="stat">
          <span class="stat-count">${esc(n)}</span>
          <span class="stat-label"><span class="dotmark ${key}"></span>${esc(IMPACT[key].label)}</span>
        </li>`).join('');

    // --- Prioritized errors ---
    const issuesHtml = issues.map((issue, index) => {
        const key = impactKey(issue.impact);
        const raw = rawViolations.find(v => v.id === issue.id);
        const examples = (raw?.nodes ?? []).slice(0, 3)
            .map(n => `<li><code>${esc(targetText(n))}</code></li>`).join('');
        const source = issue.aiGenerated === false
            ? 'axe-core (keine KI-Empfehlung verfügbar)'
            : 'axe-core + GenAI';
        const help = issue.helpUrl || raw?.helpUrl;

        return `
        <li class="issue">
          <article aria-labelledby="issue-${index}">
            <header class="issue-head">
              <span class="rank" aria-hidden="true">${String(index + 1).padStart(2, '0')}</span>
              <div>
                <h3 id="issue-${index}"><code>${esc(issue.id || 'Unbekannte Regel')}</code></h3>
                <p class="issue-sub">
                  <span class="badge ${key}">${esc(IMPACT[key].label)}</span>
                  <span class="prio"><span>Priorität</span> ${priorityDots(issue.priorityScore)}</span>
                  <span>${esc(issue.nodesCount ?? raw?.nodesCount ?? 0)} betroffene Elemente</span>
                </p>
              </div>
            </header>

            <div class="issue-body">
              <div>
                <h4>Zusammenfassung</h4>
                <p>${esc(issue.summary || 'Keine Zusammenfassung verfügbar.')}</p>
              </div>
              <div class="recommendation">
                <h4>Empfehlung</h4>
                <p>${esc(issue.recommendation || 'Keine spezifische Empfehlung verfügbar. Bitte manuell prüfen.')}</p>
              </div>
            </div>

            ${examples ? `<div class="examples"><h4>Beispiele</h4><ul>${examples}</ul></div>` : ''}

            <p class="issue-foot">
              <span>Quelle: ${esc(source)}</span>
              ${safeUrl(help) ? `<span>${linkOrText(help, `Dokumentation zu ${issue.id}`)}</span>` : ''}
            </p>
          </article>
        </li>`;
    }).join('');

    // --- Raw elements ---
    const rawRowsHtml = rawViolations.length > 0
        ? rawViolations.map((v, index) => {
            const key = impactKey(v.impact);
            return `
          <tr>
            <td>${index + 1}</td>
            <td><code>${esc(v.id || 'k. A.')}</code></td>
            <td><span class="badge ${key}">${esc(IMPACT[key].label)}</span></td>
            <td>${esc(v.description || 'Keine Beschreibung')}</td>
            <td class="num">${esc(v.nodesCount ?? 0)}</td>
          </tr>`;
        }).join('')
        : `<tr><td colspan="5">Keine Verstöße gefunden oder keine Rohdaten verfügbar.</td></tr>`;

    const colorCss = Object.entries(IMPACT).map(([key, { color }]) => `
    .badge.${key} { color: ${color}; border-color: ${color}; }
    .dotmark.${key} { background: ${color}; }`).join('');

    return `<!DOCTYPE html>
<html lang="de">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Barrierefreiheits-Report – ${esc(metadata.url)}</title>
  <style>
    :root { --ink: #111; --text: #262626; --muted: #5f5f5f; --line: #e2e2df; --soft: #f6f6f4; }
    * { box-sizing: border-box; }
    html { -webkit-text-size-adjust: 100%; }
    body {
      margin: 0; padding: 0 24px; color: var(--text); background: #fff; line-height: 1.65;
      font-family: system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
    }
    .wrap { max-width: 860px; margin: 0 auto; }
    a { color: var(--ink); text-underline-offset: 3px; }
    a:focus-visible { outline: 3px solid var(--ink); outline-offset: 2px; }
    code { font-family: ui-monospace, SFMono-Regular, Consolas, 'Courier New', monospace; font-size: 0.92em; overflow-wrap: anywhere; }
    h1, h2, h3, h4, p { margin: 0; }
    ul, ol { margin: 0; padding: 0; list-style: none; }

    .skip { position: absolute; left: -9999px; }
    .skip:focus { left: 12px; top: 12px; background: #fff; border: 2px solid var(--ink); padding: 8px 14px; z-index: 10; }

    /* Head */
    .top { padding: 64px 0 32px; border-bottom: 2px solid var(--ink); }
    .eyebrow { font-size: 0.78rem; letter-spacing: 0.14em; text-transform: uppercase; color: var(--muted); }
    h1 { font-size: clamp(2rem, 5vw, 2.8rem); line-height: 1.1; letter-spacing: -0.02em; color: var(--ink); margin: 10px 0 12px; }
    .lead { color: var(--muted); max-width: 560px; }
    .meta { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 16px 32px; margin: 32px 0 0; }
    .meta dt { font-size: 0.74rem; letter-spacing: 0.1em; text-transform: uppercase; color: var(--muted); }
    .meta dd { margin: 2px 0 0; overflow-wrap: anywhere; }

    section { padding: 40px 0 8px; }
    h2 { font-size: 1.25rem; color: var(--ink); letter-spacing: -0.01em; }
    .sub { color: var(--muted); margin: 2px 0 24px; }

    /* Overview */
    .overview { display: grid; grid-template-columns: 170px 1fr; gap: 40px; align-items: center; }
    .gauge { text-align: center; }
    .donut { width: 160px; height: 160px; }
    .cap { font-size: 0.85rem; color: var(--muted); margin-top: 4px; }
    .stats { display: grid; grid-template-columns: repeat(4, 1fr); border-top: 1px solid var(--line); border-bottom: 1px solid var(--line); }
    .stat { padding: 14px 0 14px 16px; border-left: 1px solid var(--line); }
    .stat:first-child { border-left: 0; padding-left: 0; }
    .stat-count { display: block; font-size: 2rem; font-weight: 700; line-height: 1.2; color: var(--ink); }
    .stat-label { display: flex; align-items: center; gap: 6px; font-size: 0.88rem; color: var(--muted); }
    .dotmark { width: 8px; height: 8px; border-radius: 50%; display: inline-block; }
    .stack { display: flex; height: 6px; background: var(--line); margin-top: 16px; }
    .facts { display: flex; flex-wrap: wrap; gap: 4px 24px; font-size: 0.9rem; color: var(--muted); margin-top: 12px; }
    .facts strong { color: var(--ink); }
    .callout { margin-top: 28px; padding: 14px 18px; background: var(--soft); border-left: 3px solid var(--ink); font-size: 0.92rem; }

    /* Problems */
    .issues { border-top: 1px solid var(--ink); }
    .issue { padding: 28px 0; border-bottom: 1px solid var(--line); break-inside: avoid; }
    .issue-head { display: flex; gap: 20px; align-items: flex-start; }
    .rank { font-size: 1.5rem; font-weight: 300; color: var(--muted); font-variant-numeric: tabular-nums; line-height: 1.2; min-width: 36px; }
    h3 { font-size: 1.1rem; color: var(--ink); }
    .issue-sub { display: flex; flex-wrap: wrap; gap: 6px 18px; align-items: center; margin-top: 6px; font-size: 0.88rem; color: var(--muted); }
    .badge { display: inline-block; padding: 1px 10px; border: 1.5px solid; border-radius: 999px; font-size: 0.78rem; font-weight: 700; background: #fff; white-space: nowrap; }
    .prio { display: inline-flex; align-items: center; gap: 8px; white-space: nowrap; }
    .dots { display: inline-flex; gap: 3px; }
    .dot { width: 8px; height: 8px; border-radius: 50%; border: 1px solid var(--ink); }
    .dot.on { background: var(--ink); }
    .prio-text { color: var(--ink); }

    .issue-body { display: grid; grid-template-columns: 1fr 1fr; gap: 20px 40px; margin: 18px 0 0 56px; }
    h4 { font-size: 0.74rem; letter-spacing: 0.1em; text-transform: uppercase; color: var(--muted); margin-bottom: 4px; font-weight: 600; }
    .recommendation { border-left: 3px solid var(--ink); padding-left: 16px; }
    .examples { margin: 18px 0 0 56px; }
    .examples li { background: var(--soft); padding: 3px 10px; margin-top: 4px; }
    .issue-foot { display: flex; flex-wrap: wrap; gap: 4px 24px; margin: 16px 0 0 56px; font-size: 0.85rem; color: var(--muted); }

    /* Tabkes */
    .table-wrap { overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: 0.92rem; }
    th, td { padding: 10px 12px 10px 0; text-align: left; border-bottom: 1px solid var(--line); vertical-align: top; }
    thead th { border-bottom: 1px solid var(--ink); font-size: 0.74rem; letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted); font-weight: 600; }
    td.num { text-align: right; font-variant-numeric: tabular-nums; padding-right: 0; }
    th:last-child { text-align: right; padding-right: 0; }

    .page-foot { margin-top: 48px; padding: 20px 0 48px; border-top: 1px solid var(--line); font-size: 0.85rem; color: var(--muted); }
    ${colorCss}

    @media (max-width: 720px) {
      .overview { grid-template-columns: 1fr; gap: 24px; }
      .stats { grid-template-columns: repeat(2, 1fr); }
      .stat:nth-child(3) { border-left: 0; padding-left: 0; }
      .issue-body, .examples, .issue-foot { margin-left: 0; }
      .issue-body { grid-template-columns: 1fr; }
    }
    @media print {
      body { padding: 0; font-size: 10.5pt; }
      .top { padding-top: 0; }
      .skip { display: none; }
      * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    }
  </style>
</head>
<body>
  <a class="skip" href="#main">Zum Hauptinhalt springen</a>
  <div class="wrap">
    <header class="top">
      <p class="eyebrow">Accessibility Audit · WCAG 2.1 AA</p>
      <h1>Barrierefreiheits-Report</h1>
      <p class="lead">Automatische Analyse mit axe-core und GenAI-gestützter Priorisierung der gefundenen Barrieren.</p>
      <dl class="meta">
        <div><dt>Geprüfte URL</dt><dd>${linkOrText(metadata.url, metadata.url)}</dd></div>
        <div><dt>Datum</dt><dd>${esc(dateText)}</dd></div>
        <div><dt>Modell</dt><dd>${esc(metadata.modelUsed || 'Nicht verfügbar')}</dd></div>
        <div><dt>Dauer</dt><dd>${esc(metadata.scanDuration || 'Nicht verfügbar')}</dd></div>
      </dl>
    </header>

    <main id="main">
      <section aria-labelledby="h-summary">
        <h2 id="h-summary">Überblick</h2>
        <p class="sub">Regelerfüllung und Verteilung der Verstöße nach Auswirkung.</p>
        <div class="overview">
          <div class="gauge">
            ${donut(rate, '#111')}
            <p class="cap">Regelerfüllung</p>
          </div>
          <div>
            <ul class="stats" aria-label="Verstöße nach Auswirkung">${statsHtml}
            </ul>
            ${distribution}
            <p class="facts">
              <span><strong>${esc(totalViolations)}</strong> Verstöße gesamt</span>
              <span><strong>${esc(summary.passedRules ?? 'k. A.')}</strong> bestandene Regeln</span>
              <span><strong>${esc(summary.needsManualReview ?? 'k. A.')}</strong> mit manuellem Prüfbedarf</span>
            </p>
          </div>
        </div>
        <p class="callout"><strong>Hinweis:</strong> Die Regelerfüllung gibt den Anteil bestandener automatischer Prüfregeln an. Sie ist kein Nachweis der WCAG- oder BFSG-Konformität.</p>
      </section>

      <section aria-labelledby="h-issues">
        <h2 id="h-issues">Priorisierte Probleme</h2>
        <p class="sub">Mit Lösungsvorschlägen, wichtigste zuerst.</p>
        ${issues.length > 0
        ? `<ol class="issues">${issuesHtml}</ol>`
        : `<p>Keine priorisierten Probleme verfügbar.</p>`}
      </section>

      <section aria-labelledby="h-raw">
        <h2 id="h-raw">Technische Details</h2>
        <p class="sub">Alle von axe-core gefundenen Regelverstöße (Rohdaten).</p>
        <div class="table-wrap">
          <table>
            <caption style="position:absolute;left:-9999px;">Von axe-core gefundene Regelverstöße</caption>
            <thead>
              <tr>
                <th scope="col">Nr.</th>
                <th scope="col">Regel-ID</th>
                <th scope="col">Auswirkung</th>
                <th scope="col">Beschreibung</th>
                <th scope="col">Elemente</th>
              </tr>
            </thead>
            <tbody>${rawRowsHtml}
            </tbody>
          </table>
        </div>
      </section>
    </main>

    <footer class="page-foot">
      <p>Dieser Report wurde automatisch erzeugt. Automatische Tests erkennen nur einen Teil der Barrieren; für eine vollständige Prüfung ist eine manuelle Überprüfung durch Fachpersonen nötig.</p>
    </footer>
  </div>
</body>
</html>
`;
}

// ===== CSV report =====
// Semicolon as separation
function csvCell(value) {
    let text = String(value ?? '');
    // Safety against formula injection
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
}

export function generateCsvReport(data) {
    const headers = [
        'Nr.', 'Regel-ID', 'Auswirkung', 'Priorität (5 = höchste)', 'Zusammenfassung', 'Empfehlung',
        'WCAG-Beschreibung (axe-core)', 'Betroffene Elemente', 'KI-generiert', 'Dokumentation'
    ];

    const issues = Array.isArray(data.prioritizedIssues)
        ? data.prioritizedIssues
        : data.prioritizedIssues ? Object.values(data.prioritizedIssues) : [];

    const rows = issues.map((issue, index) => {
        const raw = (data.rawViolations ?? []).find(v => v.id === issue.id);
        const key = impactKey(issue.impact);
        return [
            index + 1,
            issue.id || 'Unbekannt',
            IMPACT[key].label,
            issue.priorityScore ?? 'k. A.',
            issue.summary || 'Keine Zusammenfassung',
            issue.recommendation || 'Keine Empfehlung',
            raw?.description || 'Keine Beschreibung',
            issue.nodesCount ?? raw?.nodesCount ?? 0,
            issue.aiGenerated === false ? 'nein' : 'ja',
            issue.helpUrl || raw?.helpUrl || ''
        ].map(csvCell).join(';');
    });

    return '\uFEFF' + [headers.map(csvCell).join(';'), ...rows].join('\r\n');
}

// ===== PDF report (from HTML) =====
export async function generatePdfReport(htmlContent, outputPath) {
    const browser = await puppeteer.launch({ headless: true });
    try {
        const page = await browser.newPage();
        await page.setContent(htmlContent, { waitUntil: 'load' });
        await page.pdf({
            path: outputPath,
            format: 'A4',
            margin: { top: '15mm', right: '15mm', bottom: '18mm', left: '15mm' },
            printBackground: true,
            displayHeaderFooter: true,
            headerTemplate: '<span></span>',
            footerTemplate: `
              <div style="width:100%;font-size:8px;color:#52606d;padding:0 15mm;display:flex;justify-content:space-between;">
                <span>Barrierefreiheits-Report · WCAG 2.1 AA</span>
                <span>Seite <span class="pageNumber"></span> von <span class="totalPages"></span></span>
              </div>`
        });
    } finally {
        await browser.close();
    }
}