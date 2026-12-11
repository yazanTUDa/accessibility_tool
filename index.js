import { Command } from 'commander';
import puppeteer from 'puppeteer';
import { AxePuppeteer } from '@axe-core/puppeteer';
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import {
    calculateRuleComplianceRate,
    createHtmlReport,
    generateCsvReport,
    generatePdfReport
} from './report-generator.js';

// ===== config =====
const OLLAMA_URL = 'http://localhost:11434/api/generate';
const OLLAMA_TIMEOUT_MS = 5 * 60 * 1000;
const MAXIMUM_ATTEMPTS = 2;               // GenAI attempts
const MAXIMUM_NODES_FOR_PROMPT = 3;       // Example nodes to be given to AI per rule
const MAXIMUM_HTML_LENGTH = 300;          // Characters per HTML snippet

// Chosen error categories
const IN_SCOPE_RULES = ['image-alt', 'label', 'link-name', 'button-name'];

// Directory to save reports
const PROJECT_ROOT = path.dirname(fileURLToPath(import.meta.url));
const REPORTS_DIR = path.join(PROJECT_ROOT, 'reports');

// Fallback priority for AI
const IMPACT_FALLBACK_SCORE = { critical: 5, serious: 4, moderate: 3, minor: 2 };
const IMPACT_RANK = { critical: 4, serious: 3, moderate: 2, minor: 1 };

// JSON schema connected to Ollama parameter "format"
const AI_SCHEMA = {
    type: 'array',
    items: {
        type: 'object',
        properties: {
            id: { type: 'string' },
            priorityScore: { type: 'integer', minimum: 1, maximum: 5 },
            summary: { type: 'string' },
            recommendation: { type: 'string' }
        },
        required: ['id', 'priorityScore', 'summary', 'recommendation']
    }
};

const program = new Command();

program
    .name('access-audit')
    .description('CLI-Tool zur Barrierefreiheitsprüfung und GenAI-Priorisierung')
    .version('1.1.0');

// ===== File name and directory =====

// Check if input a URL or local HTML is and returns a URL
async function resolveTargetUrl(input) {
    try {
        const parsed = new URL(input);
        if (['http:', 'https:'].includes(parsed.protocol)) {
            return input;
        }
        if (parsed.protocol === 'file:') {
            return input;
        }
    } catch {
        // Not valid URL, check if local file
    }

    const absolutePath = path.resolve(process.cwd(), input);
    try {
        const stats = await fs.stat(absolutePath);
        if (stats.isFile()) {
            return pathToFileURL(absolutePath).href;
        }
    } catch {
        throw new Error(`Datei oder URL nicht gefunden: ${input}`);
    }

    throw new Error(`Ungültige Ziel-Eingabe (keine unterstützte URL und keine existierende HTML-Datei): ${input}`);
}

// File name from URL
function domainForFilename(targetUrl) {
    const parsed = new URL(targetUrl);
    if (parsed.protocol === 'file:') {
        const fileName = path.basename(parsed.pathname) || 'local_file';
        return `file_${fileName.replace(/[^a-z0-9._-]/gi, '_')}`;
    }
    const host = parsed.hostname.replace(/^www\./i, '').replace(/[^a-z0-9.-]/gi, '_');
    const pathPart = parsed.pathname
        .replace(/\/$/, '')
        .replace(/\.html?$/i, '')
        .replace(/\//g, '_')
        .replace(/[^a-z0-9._-]/gi, '_');
    return (host + pathPart) || 'unbekannt';
}

// Timestamp for file name
function timestampForFilename(date = new Date()) {
    const p = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}` +
        `_${p(date.getHours())}-${p(date.getMinutes())}-${p(date.getSeconds())}`;
}

// Builds complete path for report file
function createReportPathBuilder(targetUrl) {
    const base = `${domainForFilename(targetUrl)}_${timestampForFilename()}`;
    return (suffix, extension) => path.join(REPORTS_DIR, `${base}${suffix}.${extension}`);
}

// ===== GenAI level =====

// Prompt issues
function buildPromptIssues(issues) {
    return issues.map(issue => ({
        id: issue.id,
        auditStatus: issue.auditStatus,
        impact: issue.impact,
        description: issue.description,
        nodesCount: issue.nodesCount,
        exampleNodes: issue.nodes.slice(0, MAXIMUM_NODES_FOR_PROMPT).map(node => {
            const html = String(node.html ?? '');
            return html.length > MAXIMUM_HTML_LENGTH ? html.slice(0, MAXIMUM_HTML_LENGTH) + '…' : html;
        })
    }));
}

// Build prompt
function buildPrompt(promptIssues) {
    return `Du bist ein Experten-System für Barrierefreiheit (WCAG 2.1 AA). Unten steht eine Liste von Regelverstößen (JSON), die axe-core auf einer Webseite automatisch gefunden hat. Pro Eintrag sind bis zu ${MAXIMUM_NODES_FOR_PROMPT} Beispiel-Elemente enthalten.

Aufgabe:
1. Vergib für JEDEN Eintrag einen priorityScore als Ganzzahl von 1 bis 5. 5 = höchste Priorität (blockiert die Nutzung für Menschen mit Behinderungen weitgehend), 1 = niedrigste Priorität. Orientiere dich am Feld "impact" (critical = 5, serious = 4, moderate = 3, minor = 1 bis 2) und weiche höchstens um 1 davon ab, wenn die Beispiel-Elemente es nahelegen.

2. Schreibe pro Eintrag eine kurze Zusammenfassung des Problems auf Deutsch (ein Satz).
3. Schreibe pro Eintrag eine konkrete, praxisnahe Handlungsempfehlung auf Deutsch (ein bis drei Sätze).
4. Wenn der "auditStatus" eines Eintrags "needsReview" ist, weise den Nutzer in der Handlungsempfehlung explizit darauf hin, dass dies ein potenzieller Fehler ist, der manuell auf der Website geprüft werden muss, um das WCAG-Kriterium sicherzustellen.
5. Verwende exakt die "id" aus der Eingabe. Erfinde keine zusätzlichen Einträge.
6. Antworte ausschließlich mit einem JSON-Array mit den Feldern id, priorityScore, summary und recommendation.

Befunde:
${JSON.stringify(promptIssues, null, 2)}`;
}

// call GenAI Ollama
async function callOllama(prompt, modelName) {
    const response = await fetch(OLLAMA_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            model: modelName,
            prompt,
            stream: false,
            format: AI_SCHEMA
        }),
        signal: AbortSignal.timeout(OLLAMA_TIMEOUT_MS)
    });

    if (!response.ok) {
        throw new Error(`Ollama Server Fehler: ${response.status} ${response.statusText}`);
    }

    const data = await response.json();
    return JSON.parse(data.response);
}

function toEntryArray(raw) {
    if (Array.isArray(raw)) return raw;
    if (raw && typeof raw === 'object') {
        const nestedArray = Object.values(raw).find(Array.isArray);
        return nestedArray ?? Object.values(raw);
    }
    return [];
}

function sanitizeEntry(entry, knownIds) {
    if (!entry || typeof entry !== 'object') return null;

    const id = typeof entry.id === 'string' ? entry.id.trim() : '';
    const priorityScore = Number(entry.priorityScore);
    const summary = typeof entry.summary === 'string' ? entry.summary.trim() : '';
    const recommendation = typeof entry.recommendation === 'string' ? entry.recommendation.trim() : '';

    const valid =
        knownIds.has(id) &&
        Number.isInteger(priorityScore) && priorityScore >= 1 && priorityScore <= 5 &&
        summary.length > 0 &&
        recommendation.length > 0;

    return valid ? { id, priorityScore, summary, recommendation } : null;
}

// Analyze issues with AI
async function analyzeWithGenAI(issues, modelName) {
    const knownIds = new Set(issues.map(issue => issue.id));
    const prompt = buildPrompt(buildPromptIssues(issues));

    for (let attempt = 1; attempt <= MAXIMUM_ATTEMPTS; attempt++) {
        try {
            const raw = await callOllama(prompt, modelName);
            const seen = new Set();
            const entries = [];

            for (const candidate of toEntryArray(raw)) {
                const entry = sanitizeEntry(candidate, knownIds);
                if (entry && !seen.has(entry.id)) {
                    seen.add(entry.id);
                    entries.push(entry);
                }
            }

            if (entries.length > 0) return entries;
            console.warn(`Versuch ${attempt}/${MAXIMUM_ATTEMPTS}: Keine gültigen Einträge in der KI-Antwort.`);
        } catch (error) {
            console.warn(`Versuch ${attempt}/${MAXIMUM_ATTEMPTS}: GenAI-Analyse fehlgeschlagen (${error.message})`);
        }
    }
    return [];
}

function mergeFindings(issues, aiEntries) {
    const aiById = new Map(aiEntries.map(entry => [entry.id, entry]));

    return issues
        .map(issue => {
            const impact = issue.impact || 'minor';
            const ai = aiById.get(issue.id);
            const inScope = IN_SCOPE_RULES.includes(issue.id);

            let fallbackRecommendation;
            if (inScope) {
                fallbackRecommendation = 'Keine KI-Empfehlung verfügbar. Bitte die Dokumentation unter helpUrl prüfen.';
            } else {
                fallbackRecommendation = 'Außerhalb des Schwerpunkts dieser Arbeit (keine KI-Analyse). Bitte die Dokumentation unter helpUrl prüfen.';
            }

            return {
                id: issue.id,
                auditStatus: issue.auditStatus,
                impact,
                priorityScore: ai ? ai.priorityScore : (IMPACT_FALLBACK_SCORE[impact] ?? 2),
                summary: ai ? ai.summary : issue.description,
                recommendation: ai ? ai.recommendation : fallbackRecommendation,
                helpUrl: issue.helpUrl,
                nodesCount: issue.nodesCount,
                aiGenerated: Boolean(ai),
                inScope
            };
        })
        .sort((a, b) =>
            Number(b.inScope) - Number(a.inScope) ||
            b.priorityScore - a.priorityScore ||
            (IMPACT_RANK[b.impact] ?? 0) - (IMPACT_RANK[a.impact] ?? 0)
        );
}

function countByImpact(violations, impact) {
    return violations.filter(v => v.impact === impact).length;
}

// ===== SCAN CLI =====
program
    .command('scan')
    .description('Prüft eine Ziel-URL oder eine lokale HTML-Datei auf WCAG 2.1 AA Verstöße')
    .argument('<target>', 'Ziel-URL oder Pfad zu einer lokalen HTML-Datei')
    .option('-m, --model <model>', 'Ollama Modellname', 'gemma2:2b')
    .option('--all-rules', 'Alle WCAG-A/AA-Regeln prüfen', false)
    .option('--html', 'HTML-Report generieren', false)
    .option('--pdf', 'PDF-Report generieren', false)
    .option('--csv', 'CSV-Report generieren', false)
    .action(async (targetInput, options) => {
        let targetUrl;
        try {
            targetUrl = await resolveTargetUrl(targetInput);
        } catch (error) {
            console.error(`${error.message}`);
            process.exitCode = 1;
            return;
        }

        const reportPath = createReportPathBuilder(targetUrl);
        const ruleScope = options.allRules ? 'allRules' : 'fourClasses';

        console.log(`\n Starte Stufe 1: Deterministischer Scan für ${targetUrl}...`);
        console.log(options.allRules
            ? ' Modus: alle WCAG-A/AA-Regeln (KI nur für die vier Fehlerklassen)\n'
            : ` Modus: vier Fehlerklassen (${IN_SCOPE_RULES.join(', ')})\n`);
        const startTime = Date.now();

        // --- axe-core ---
        let results;
        let browser;
        try {
            browser = await puppeteer.launch({ headless: true });
            const page = await browser.newPage();

            await page.setBypassCSP(true);

            const response = await page.goto(targetUrl, { waitUntil: 'load', timeout: 60000 });

            // check HTTP-error status only if not local HTML
            if (response && !targetUrl.startsWith('file:') && !response.ok()) {
                throw new Error(`Seite antwortet mit HTTP ${response.status()}`);
            }

            await page.waitForFunction(() => document.readyState === 'complete', { timeout: 30000 });
            await new Promise(resolve => setTimeout(resolve, 500));

            let axe = new AxePuppeteer(page);
            axe = options.allRules
                ? axe.withTags(['wcag2a', 'wcag21a', 'wcag2aa', 'wcag21aa'])
                : axe.withRules(IN_SCOPE_RULES);

            results = await axe.analyze();
        } catch (error) {
            console.error('Fehler beim Scan:', error.message);
            process.exitCode = 1;
            return;
        } finally {
            if (browser) await browser.close();
        }

        const violations = results.violations || [];
        const passedRules = (results.passes || []).length;
        const needsManualReview = (results.incomplete || []).length;

        console.log(`Scan abgeschlossen. Gefundene Regelverstöße: ${violations.length} (bestandene Regeln: ${passedRules})\n`);

        try {
            await fs.mkdir(REPORTS_DIR, { recursive: true });

            if (violations.length === 0 && needsManualReview === 0) {
                console.log('Keine Verstöße oder manuelle Prüfungen gefunden.');

                const emptyReport = {
                    metadata: {
                        url: targetUrl,
                        scannedAt: new Date().toISOString(),
                        scanDuration: `${((Date.now() - startTime) / 1000).toFixed(2)} Sekunden`,
                        totalViolations: 0,
                        modelUsed: options.model,
                        aiEntriesValid: 0,
                        ruleScope
                    },
                    summary: {
                        totalCritical: 0,
                        totalSerious: 0,
                        totalModerate: 0,
                        totalMinor: 0,
                        passedRules,
                        needsManualReview: 0,
                        ruleComplianceRate: calculateRuleComplianceRate(passedRules, 0)
                    },
                    prioritizedIssues: [],
                    rawViolations: []
                };
                const emptyFile = reportPath('', 'json');
                await fs.writeFile(emptyFile, JSON.stringify(emptyReport, null, 2));
                console.log(`JSON-Report gespeichert: ${path.relative(PROJECT_ROOT, emptyFile)}`);
                return;
            }

            if (violations.length === 0 && needsManualReview > 0) {
                console.log(`Keine automatisch erkennbaren Verstöße gefunden, aber ${needsManualReview} Regeln benötigen eine manuelle Prüfung. Generiere Report...`);
            }

            const allFindings = [
                ...violations.map(issue => ({ ...issue, auditStatus: 'violation' })),
                ...(results.incomplete || []).map(issue => ({ ...issue, auditStatus: 'needsReview' }))
            ];

            const filteredIssues = allFindings.map(issue => ({
                id: issue.id,
                auditStatus: issue.auditStatus,
                impact: issue.impact,
                description: issue.description,
                helpUrl: issue.helpUrl,
                nodesCount: issue.nodes.length,
                nodes: issue.nodes.map(node => ({
                    html: node.html,
                    target: node.target
                }))
            }));

            const rawOutputFile = reportPath('_raw', 'json');
            await fs.writeFile(rawOutputFile, JSON.stringify(filteredIssues, null, 2));
            console.log(`Rohdaten gespeichert: ${path.relative(PROJECT_ROOT, rawOutputFile)}`);

            // --- Step 2: GenAI ---
            const aiInput = filteredIssues.filter(issue => IN_SCOPE_RULES.includes(issue.id));
            let aiEntries = [];

            if (aiInput.length > 0) {
                console.log(`Starte Stufe 2: GenAI-Priorisierung mit Modell "${options.model}" (${aiInput.length} Regel(n))...\n`);
                aiEntries = await analyzeWithGenAI(aiInput, options.model);

                if (aiEntries.length === 0) {
                    console.warn('Keine gültige GenAI-Analyse erhalten. Report enthält Fallback-Werte aus axe-core.\n');
                } else if (aiEntries.length < aiInput.length) {
                    console.warn(`GenAI lieferte nur für ${aiEntries.length} von ${aiInput.length} Regeln einen gültigen Eintrag. Für den Rest gelten Fallback-Werte.\n`);
                }
            } else {
                console.log('Keine Befunde in den vier Fehlerklassen. GenAI-Stufe wird übersprungen.\n');
            }

            const prioritizedIssues = mergeFindings(filteredIssues, aiEntries);

            const totalCritical = countByImpact(violations, 'critical');
            const totalSerious = countByImpact(violations, 'serious');
            const totalModerate = countByImpact(violations, 'moderate');
            const totalMinor = countByImpact(violations, 'minor');

            const finalReport = {
                metadata: {
                    url: targetUrl,
                    scannedAt: new Date().toISOString(),
                    scanDuration: `${((Date.now() - startTime) / 1000).toFixed(2)} Sekunden`,
                    totalViolations: violations.length,
                    modelUsed: options.model,
                    aiEntriesValid: aiEntries.length,
                    ruleScope
                },
                summary: {
                    totalCritical,
                    totalSerious,
                    totalModerate,
                    totalMinor,
                    passedRules,
                    needsManualReview,
                    ruleComplianceRate: calculateRuleComplianceRate(passedRules, violations.length)
                },
                prioritizedIssues,
                rawViolations: filteredIssues
            };

            const jsonOutputFile = reportPath('', 'json');
            await fs.writeFile(jsonOutputFile, JSON.stringify(finalReport, null, 2));
            console.log(`JSON-Report gespeichert: ${path.relative(PROJECT_ROOT, jsonOutputFile)}`);

            if (options.html || options.pdf) {
                const htmlReport = createHtmlReport(finalReport);
                if (options.html) {
                    const htmlOutputFile = reportPath('', 'html');
                    await fs.writeFile(htmlOutputFile, htmlReport);
                    console.log(`HTML-Report generiert: ${path.relative(PROJECT_ROOT, htmlOutputFile)}`);
                }
                if (options.pdf) {
                    const pdfOutputFile = reportPath('', 'pdf');
                    await generatePdfReport(htmlReport, pdfOutputFile);
                    console.log(`PDF-Report generiert: ${path.relative(PROJECT_ROOT, pdfOutputFile)}`);
                }
            }

            if (options.csv) {
                const csvOutputFile = reportPath('', 'csv');
                await fs.writeFile(csvOutputFile, generateCsvReport(finalReport));
                console.log(`CSV-Report generiert: ${path.relative(PROJECT_ROOT, csvOutputFile)}`);
            }

            console.log('\n--- Zusammenfassung ---');
            console.log(`Verstöße: ${violations.length} (Kritisch: ${totalCritical}, Ernst: ${totalSerious}, Mittel: ${totalModerate}, Gering: ${totalMinor})`);
            console.log(`Bestandene Regeln: ${passedRules} | Regelerfüllung: ${finalReport.summary.ruleComplianceRate}%${options.allRules ? '' : ' (bezogen auf die geprüften Fehlerklassen)'}`);
            console.log(`Regeln mit manuellem Prüfbedarf: ${needsManualReview}`);

            console.log('\n--- Priorisierte Befunde ---');
            console.table(prioritizedIssues.map(issue => ({
                Regel: issue.id,
                Status: issue.auditStatus,
                Auswirkung: issue.impact,
                Prioritaet: issue.priorityScore,
                Elemente: issue.nodesCount,
                Schwerpunkt: issue.inScope ? 'ja' : 'nein',
                KI: issue.aiGenerated ? 'ja' : 'nein'
            })));
        } catch (error) {
            console.error('Fehler bei Analyse oder Report-Erstellung:', error.message);
            process.exitCode = 1;
        }
    });

program.parse(process.argv);