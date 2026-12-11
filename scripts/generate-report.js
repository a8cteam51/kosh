#!/usr/bin/env node

/**
 * kosh report generator (HTML output)
 *
 * Reads a kosh JSON report (functional, performance, accessibility, shop or AEO)
 * and emits a self-contained HTML file with inline CSS, color-coded
 * severity, collapsible sections, and inline screenshots when findings reference them.
 *
 * Usage:
 *   node generate-report.js <json-file> [--functional|--performance|--accessibility|--shop|--aeo] [--skip-validation]
 *
 * AEO reports are auto-detected from `report.mode === "aeo"`; --aeo forces the
 * AEO branch explicitly. The test-type flag affects the output filename.
 * Design tokens (colors, fonts) live in the TOKENS constant below — edit them
 * there if the report's look needs to change. The AEO renderer keeps its own copy.
 */

const fs = require('fs');
const path = require('path');
const { TYPE_FLAGS, describeProvenance } = require('./stamp-provenance.js');
const { checkReport, isDateTime, looksLikePerformance, typesFor } = require('./validate-report.js');
const { makeReportsDir, reportsDir: findReportsDir } = require('../collectors/capture.js');

const inputFile = process.argv[2];
const args = process.argv.slice(3);

if (!inputFile) {
  console.error('Usage: node generate-report.js <report.json> [--functional|--performance|--accessibility|--shop|--aeo] [--skip-validation]');
  process.exit(1);
}

const unknownFlags = args.filter((a) => !TYPE_FLAGS.includes(a) && a !== '--skip-validation');
if (unknownFlags.length > 0) {
  console.error(`Error: unknown flag ${unknownFlags.join(' ')}. Pass at most one of ${TYPE_FLAGS.join(' ')}, plus --skip-validation.`);
  process.exit(1);
}
const typeFlags = [...new Set(args.filter((a) => TYPE_FLAGS.includes(a)))];
if (typeFlags.length > 1) {
  console.error(`Error: pass one test type flag, not several: ${typeFlags.join(' ')}`);
  process.exit(1);
}

const testTypeLabel = typeFlags[0]?.slice(2).toUpperCase() ?? null;

if (!fs.existsSync(inputFile)) {
  console.error(`Error: Input file not found at ${inputFile}`);
  process.exit(1);
}

const report = JSON.parse(fs.readFileSync(inputFile, 'utf8'));

// ===== Shared helpers (used by both QA renderer and renderAeoReport) =====

const reportsDir = findReportsDir();

const escHtml = (val) =>
  String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const escAttr = escHtml;

// The reports run no script, so text a tested site wrote can't run in a client's browser even if an escape is missed.
const CSP = "script-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

const renderProvenance = (provenance) =>
  provenance && typeof provenance === 'object' ? `<p>${escHtml(describeProvenance(provenance))}</p>` : '';

// sanitizeHref returns the input, control characters removed, only if it parses as a safe href:
// - http:// or https:// schemes
// - relative paths, fragments, no-scheme URLs (no colon-scheme prefix)
// Anything else (javascript:, data:, vbscript:, file:, etc.) returns null.
// Used by renderLink to render plain text when an href is unsafe so we never
// produce an anchor that could execute script.
const sanitizeHref = (value) => {
  if (value == null) return null;
  // Browsers drop tabs, newlines and leading control characters before parsing, so `java\tscript:` must not read as relative.
  const str = String(value).replace(/[\u0000-\u001F\u007F]/g, '').trim();
  if (!str) return null;
  const schemeMatch = str.match(/^([a-z][a-z0-9+\-.]*):/i);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    return (scheme === 'http' || scheme === 'https') ? str : null;
  }
  return str; // relative path, fragment, or scheme-less — safe
};

// renderLink emits a safe <a> when the href passes the scheme whitelist,
// or escaped plain text otherwise. Both arguments come from report data,
// so we treat them as untrusted.
const renderLink = (href, text) => {
  const display = text != null ? text : href;
  const safe = sanitizeHref(href);
  if (!safe) return escHtml(display ?? '');
  return `<a href="${escAttr(safe)}" target="_blank" rel="noopener noreferrer">${escHtml(display)}</a>`;
};

const getWebsiteName = (url) => {
  try {
    const urlObj = new URL(url);
    const domain = urlObj.hostname.replace('www.', '');
    return domain.split('.')[0].charAt(0).toUpperCase() + domain.split('.')[0].slice(1);
  } catch {
    return 'Website';
  }
};

const websiteName = report.websiteName || getWebsiteName(report.url);
// Default to 'production' to match the AEO schema's documented default and
// the kosh skills' own behavior. The QA renderer also writes this through
// the env-tag CSS; the .env-tag--production class exists for both paths.
const environment = report.environment || 'production';
const dated = isDateTime(report.timestamp);
const reportDate = dated ? new Date(report.timestamp).toLocaleString() : 'unknown';

// ===== Dispatch =====
//
// AEO reports use a different data shape (criteria/signals/applicableSchemas,
// no mobile/desktop blocks). Dispatch is explicit and validated:
//   * `--aeo` forces the AEO renderer.
//   * `report.mode === "aeo"` auto-routes to the AEO renderer.
//   * An AEO-shaped report missing `mode` produces a loud error rather than
//     silently rendering through the functional path.
//   * Non-AEO flags on an AEO report (or vice versa) error.
//
// renderAeoReport is a hoisted function declaration at the bottom of this file.

const aeoFlagSet = args.includes('--aeo');
const qaFlagSet = typeFlags.some((a) => a !== '--aeo');
const modeIsAeo = report.mode === 'aeo';
const looksLikeAeo =
  modeIsAeo ||
  (report.criteria && typeof report.criteria === 'object' &&
   ['technicalHealth', 'structuredData', 'aeoReadiness'].every((k) => k in report.criteria));

if (aeoFlagSet && !looksLikeAeo) {
  console.error('Error: --aeo flag set but the report shape is not AEO (no `mode: "aeo"` and no AEO-shaped `criteria` block). Refusing to produce a misleading empty report.');
  process.exit(1);
}
if (looksLikeAeo && qaFlagSet) {
  console.error('Error: report appears to be AEO-shaped, but a non-AEO flag was passed. Did you mean --aeo?');
  process.exit(1);
}
if (looksLikeAeo && !modeIsAeo) {
  console.error('Error: report has AEO-shaped `criteria` but is missing `mode: "aeo"`. Add the field and re-run.');
  process.exit(1);
}
// Every render path checks here; a top-level return, not process.exit, lets a long refusal drain to a pipe.
if (!args.includes('--skip-validation') && !checkReport(report, inputFile, typesFor(args, report))) {
  process.exitCode = 1;
  return;
}
if (modeIsAeo || aeoFlagSet) {
  renderAeoReport(report, inputFile, testTypeLabel);
  process.exit(0);
}

const severities = ['critical', 'high', 'medium', 'low'];
const severityLabels = {
  critical: 'Critical',
  high: 'High priority',
  medium: 'Medium priority',
  low: 'Low priority',
};
const severityCounts = Object.fromEntries(
  severities.map((s) => [s, (report.issues?.[s] || []).length])
);
const totalFindings = severities.reduce((sum, s) => sum + severityCounts[s], 0);

// Detect which skill data is present so the report title reflects what was actually run.
const hasPerformanceData = looksLikePerformance(report);
const hasAccessibilityData = !!(report.mobile?.a11y || report.desktop?.a11y);
const hasShopData = !!report.shop;

let runTypesLabel;
if (testTypeLabel) {
  runTypesLabel = testTypeLabel.toLowerCase();
} else {
  const parts = [];
  if (hasPerformanceData) parts.push('performance');
  if (hasAccessibilityData) parts.push('accessibility');
  if (hasShopData) parts.push('shop');
  if (parts.length === 0) parts.push('functional');
  runTypesLabel = parts.join(' + ');
}

const IMAGE_MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };
const LOCAL_RELATIVE_PATH = /^(?!\/)[\w\-. /]+$/;
let inlinedCount = 0;

// Paths come from the report JSON: this blocks `../` and absolute paths, not symlinks planted inside kosh-reports/.
const inlineScreenshot = (relPath) => {
  const file = path.resolve(reportsDir, String(relPath));
  const mime = IMAGE_MIME[path.extname(file).toLowerCase()];
  if (!mime || !file.startsWith(reportsDir + path.sep) || !fs.existsSync(file)) return null;
  inlinedCount += 1;
  return `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`;
};

// Inlined because every run shares kosh-reports/screenshots/, so a later run can overwrite the files an older report names.
const renderScreenshots = (screenshots) => {
  if (!Array.isArray(screenshots) || screenshots.length === 0) return '';
  const figures = screenshots
    .map((relPath) => {
      const filename = String(relPath).split('/').pop();
      const dataUri = inlineScreenshot(relPath);
      if (!dataUri) {
        // A remote or scheme-carrying src would load the moment the report opens, so the fallback only keeps plain paths inside kosh-reports/.
        const ref = String(relPath);
        const keep = LOCAL_RELATIVE_PATH.test(ref) && !ref.split('/').includes('..');
        console.warn(`Warning: screenshot not inlined, ${keep ? 'left as an external reference' : 'dropped (not a path inside kosh-reports/)'}: ${relPath}`);
        if (!keep) return '';
      }
      const imgTag = `<img src="${escAttr(dataUri || relPath)}" alt="${escAttr(filename)}" loading="lazy">`;
      // A data: URI can't be a link target, so an inlined image expands in place instead.
      const media = dataUri
        ? `<details class="screenshot__expand"><summary title="Expand screenshot">${imgTag}</summary></details>`
        : `<a href="${escAttr(relPath)}" target="_blank" rel="noopener noreferrer">${imgTag}</a>`;
      return `<figure class="screenshot">${media}<figcaption>${escHtml(filename)}</figcaption></figure>`;
    })
    .join('');
  return figures ? `<div class="screenshots">${figures}</div>` : '';
};

const renderPages = (pages) => {
  if (!Array.isArray(pages) || pages.length === 0) return '';
  const items = pages
    .map((p) => `<li>${renderLink(p)}</li>`)
    .join('');
  return `<details class="pages"><summary>${pages.length} page${pages.length === 1 ? '' : 's'}</summary><ul>${items}</ul></details>`;
};

const WCAG_NAMES = { '1.4.3': '1.4.3 Contrast (Minimum)', '1.4.11': '1.4.11 Non-text Contrast' };
const fixPlace = ({ kind, path: file, line, detail }) => `${kind}${file ? `: ${file}${line ? `:${line}` : ''}` : ''} — ${detail}`;

const renderFinding = (finding, index) => {
  const extraFields = [];
  if (finding.impact) extraFields.push(`<dt>Impact</dt><dd>${escHtml(finding.impact)}</dd>`);
  if (finding.fix) extraFields.push(`<dt>Fix</dt><dd>${escHtml(finding.fix)}</dd>`);
  if (finding.metric) extraFields.push(`<dt>Metric</dt><dd>${escHtml(finding.metric)}</dd>`);
  if (finding.wcag_criterion) extraFields.push(`<dt>WCAG</dt><dd>${escHtml(finding.wcag_criterion)}</dd>`);
  if (finding.wcag) extraFields.push(`<dt>WCAG</dt><dd>${escHtml(WCAG_NAMES[finding.wcag] ?? finding.wcag)}</dd>`);
  if (finding.fixAt) extraFields.push(`<dt>Where</dt><dd>${escHtml(fixPlace(finding.fixAt))}</dd>`);
  const extraDl = extraFields.length ? `<dl class="finding__extra">${extraFields.join('')}</dl>` : '';
  const device = finding.device ? `<span class="finding__device">${escHtml(finding.device)}</span>` : '';
  const id = finding.id ? `<span class="finding__id">${escHtml(finding.id)}</span>` : '';
  // Functional measures only contrast, so any other accessibility observation points at the full audit.
  const referred = runTypesLabel === 'functional' && finding.category === 'Accessibility' && !finding.wcag
    ? '<p class="check__referred">Run <code>/kosh:a11y</code> for a full accessibility audit: this test measures contrast only.</p>'
    : '';
  return `
    <article class="finding" id="finding-${index}">
      <header class="finding__header">
        ${id}<h4 class="finding__category">${escHtml(finding.category || 'Finding')}</h4>
        ${device}
      </header>
      <p class="finding__issue">${escHtml(finding.issue)}</p>
      ${extraDl}
      ${referred}
      ${renderPages(finding.pages)}
      ${renderScreenshots(finding.screenshots)}
    </article>
  `;
};

const renderSeverityBlock = (sev) => {
  const findings = report.issues?.[sev] || [];
  const count = findings.length;
  const label = severityLabels[sev];
  if (count === 0) {
    return `
      <section class="severity-block severity-block--${sev} severity-block--empty">
        <header class="severity-block__header">
          <h3>${label}</h3>
          <span class="severity-block__count">0</span>
        </header>
      </section>
    `;
  }
  const rendered = findings.map((f, i) => renderFinding(f, `${sev}-${i}`)).join('');
  return `
    <details class="severity-block severity-block--${sev}" open>
      <summary class="severity-block__header">
        <h3>${label}</h3>
        <span class="severity-block__count">${count}</span>
      </summary>
      <div class="severity-block__body">
        ${rendered}
      </div>
    </details>
  `;
};

const CHECK_OUTCOMES = {
  'no-issue': 'No issue',
  'finding-raised': 'Finding raised',
  inconclusive: 'Inconclusive',
  'out-of-scope': 'Out of scope',
  unknown: 'Recorded',
};

const renderCheck = (check) => {
  const outcome = check.outcome in CHECK_OUTCOMES ? check.outcome : 'unknown';
  const area = check.area ? `<span class="check__area">${escHtml(check.area)}</span>` : '';
  const referred = check.referredTo
    ? `<p class="check__referred">Run <code>${escHtml(check.referredTo)}</code> to investigate this</p>`
    : '';
  return `
    <article class="check">
      <header class="check__header">
        <span class="check__outcome check__outcome--${outcome}">${escHtml(CHECK_OUTCOMES[outcome])}</span>
        ${area}
      </header>
      <p class="check__what">${escHtml(check.check)}</p>
      <p class="check__detail">${escHtml(check.detail)}</p>
      ${referred}
    </article>
  `;
};

const explorationPass = Array.isArray(report.explorationPass) ? report.explorationPass : [];
// Clean results are coverage evidence, not action items: collapse them, keep the rest open.
const cleanChecks = explorationPass.filter((c) => c.outcome === 'no-issue');
const notableChecks = explorationPass.filter((c) => c.outcome !== 'no-issue');
const cleanChecksBlock = cleanChecks.length
  ? `
    <details class="exploration__clean">
      <summary class="exploration__clean-summary">${cleanChecks.length} check${cleanChecks.length === 1 ? '' : 's'} found no issue</summary>
      <div class="exploration__grid exploration__clean-body">${cleanChecks.map(renderCheck).join('')}</div>
    </details>`
  : '';
const explorationSection = explorationPass.length
  ? `
  <section class="exploration">
    <h2>Exploration pass</h2>
    <p class="section__intro">Threads investigated beyond the findings above, recorded whatever the outcome — so a reader can tell the difference between a surface that was checked and found clean, and one nobody looked at.</p>
    ${notableChecks.length ? `<div class="exploration__grid">${notableChecks.map(renderCheck).join('')}</div>` : ''}
    ${cleanChecksBlock}
  </section>`
  : '';

const pathOf = (url) => {
  try { const parsed = new URL(url); return parsed.pathname + parsed.search; } catch { return String(url); }
};
const reportOrigin = (() => { try { return new URL(report.url).origin; } catch { return null; } })();
// A path alone would hide a second origin (www., http) or a fragment, so those keep the full URL.
const listLabel = (url) => {
  try { const parsed = new URL(url); return parsed.origin === reportOrigin && !parsed.hash ? pathOf(url) : String(url); } catch { return String(url); }
};
const visitedPages = Array.isArray(report.visitedPages) ? report.visitedPages : [];
const visitedPagesList = visitedPages.length
  ? `<ul>${visitedPages.map((p) => `<li>${renderLink(p, listLabel(p))}</li>`).join('')}</ul>`
  : '<p class="muted">Not recorded.</p>';

const published = report.published && typeof report.published === 'object' ? report.published : null;
const notReached = Array.isArray(published?.notReached) ? published.notReached.filter((url) => typeof url === 'string') : [];
const publishedSummary = () => {
  if (published.error) return `kosh couldn't read the site's published pages: ${escHtml(published.error)}.`;
  const capped = published.source === 'REST API' && published.total > 100;
  const none = capped ? 'This run loaded each of the 100 kosh read, or saw a link to it.' : 'This run loaded each one or saw a link to it.';
  return `The site has ${escHtml(published.total)} published pages (from its ${escHtml(published.source)}${capped ? ', of which kosh read the newest 100' : ''}). ${notReached.length ? 'This run neither loaded these nor saw a link to them:' : none}`;
};
const publishedBlock = published
  ? `
    <div class="visited-pages">
      <h3>Published pages not reached</h3>
      <p>Read from the site by kosh after the run, not reported by the model. ${publishedSummary()}</p>
      ${notReached.length ? `<ul>${notReached.map((url) => `<li>${renderLink(url, listLabel(url))}</li>`).join('')}</ul>` : ''}
    </div>`
  : '';

// Core Web Vitals thresholds: https://web.dev/articles/vitals
const BANDS = { lcp: [2500, 4000], cls: [0.1, 0.25] };
const BAND_LABELS = { good: 'Good', fair: 'Needs improvement', poor: 'Poor' };
const MOBILE_MAX_WIDTH = 767;
const PERFORMANCE_FLOOR = 4;

const measuredPages = Array.isArray(report.pages) ? report.pages.filter((page) => page && typeof page === 'object') : [];
const viewportLabel = (viewport) => {
  const width = Number(String(viewport).split('x')[0]);
  if (!/^\d+x\d+$/.test(String(viewport))) return 'unknown viewport';
  return `${width <= MOBILE_MAX_WIDTH ? 'Mobile' : 'Desktop'} ${viewport.replace('x', '×')}`;
};
const isNumber = (value) => typeof value === 'number' && Number.isFinite(value);
const ms = (value) => (isNumber(value) ? `${Math.round(value)} ms` : '—');
const kb = (value) => (isNumber(value) ? `${Math.round(value / 1024)} KB` : '—');

const vitalCell = (metric, value, settled) => {
  if (!isNumber(value)) return '<td>—</td>';
  // Banded on the number shown, so a value can't read as a threshold and sit in the band above it.
  const shown = (metric === 'lcp' ? value / 1000 : value).toFixed(3);
  const rated = Number(shown) * (metric === 'lcp' ? 1000 : 1);
  const level = rated <= BANDS[metric][0] ? 'good' : rated <= BANDS[metric][1] ? 'fair' : 'poor';
  return `<td class="vital vital--${level}">${shown}${metric === 'lcp' ? ' s' : ''}${settled === false ? '*' : ''}<span class="vital__band">${BAND_LABELS[level]}</span></td>`;
};

const pageRow = (page) => {
  const ok = !page.failure && isNumber(page.status) && page.status < 300;
  const status = ok ? '' : `<span class="page-status">${escHtml(page.failure ? `Failed: ${page.failure}` : `HTTP ${page.status ?? 'status unknown'}`)}</span>`;
  const visits = page.visits > 1 ? ` <span class="muted">(${escHtml(page.visits)} loads, first measured)</span>` : '';
  const loggedIn = page.loggedIn === true ? ' <span class="muted">(logged in)</span>' : '';
  return `
        <tr>
          <th scope="row">${renderLink(page.url, pathOf(page.url))}${visits}${loggedIn}${status}</th>
          <td class="nowrap">${escHtml(viewportLabel(page.viewport))}</td>
          ${vitalCell('lcp', page.lcp, page.vitalsSettled)}
          ${vitalCell('cls', page.cls, page.vitalsSettled)}
          <td class="num">${ms(page.loadTime)}</td>
          <td class="num">${ms(page.ttfb)}</td>
          <td class="num">${kb(page.transferSize)}</td>
          <td class="num">${kb(page.resourceTransferSize)}</td>
          <td class="num">${Array.isArray(page.console) ? page.console.length : 0}</td>
          <td class="num">${Array.isArray(page.network) ? page.network.length : 0}</td>
        </tr>`;
};

// A row seen on every page that loaded is site-wide; the rest name the pages they were seen on.
const placeOf = (page) => `${pathOf(page.url)} (${viewportLabel(page.viewport)})`;
const loadedPages = measuredPages.filter((page) => !page.failure);
const loadedPlaces = loadedPages.map(placeOf);
const loadedPaths = new Set(loadedPages.map((page) => pathOf(page.url)));
const patterns = (kind, describe) => {
  const seen = new Map();
  for (const page of measuredPages) {
    for (const row of Array.isArray(page[kind]) ? page[kind] : []) {
      const key = describe(row || {});
      if (!seen.has(key)) seen.set(key, new Set());
      seen.get(key).add(placeOf(page));
    }
  }
  return [...seen].map(([text, where]) => {
    const scope = loadedPaths.size > 1 && loadedPlaces.every((place) => where.has(place)) ? 'Site-wide' : [...where].join(', ');
    return `<li><code>${escHtml(text)}</code> <span class="muted">${escHtml(scope)}</span></li>`;
  }).join('');
};
const consolePatterns = patterns('console', (row) => `${row.level}: ${row.text}`);
const networkPatterns = patterns('network', (row) => `${row.status ?? row.failure ?? 'no response'} ${row.resourceType}: ${row.url}`);

const coveredPages = new Set(visitedPages).size;
const loggedInRows = measuredPages.filter((page) => page.loggedIn === true).length;
const pagesSection = measuredPages.length
  ? `
  <section class="pages-measured">
    <h2>Pages measured</h2>
    <p class="section__intro">Numbers recorded by the browser, not reported by the model: the first load of each page at each viewport, one lab load each. LCP and CLS are banded by the Core Web Vitals thresholds (LCP good up to 2.5 s, poor over 4 s; CLS good up to 0.1, poor over 0.25), which ranks the pages against each other but is not a Core Web Vitals assessment: that needs field data from real visitors. * means a new LCP candidate or layout shift arrived in the last second before the read ended, or the page shifted more often than the 150 times Chrome keeps, so its CLS is at least the number shown. HTML and Files are the bytes transferred for the page's document and for everything else it loaded. Files near 0 KB means they came from a warm cache, which flatters the page's numbers.</p>
    ${coveredPages < PERFORMANCE_FLOOR ? `<p class="pages-measured__note">This run covered ${coveredPages} page${coveredPages === 1 ? '' : 's'}; the performance check covers at least ${PERFORMANCE_FLOOR} where the site has them.</p>` : ''}
    ${loggedInRows ? `<p class="pages-measured__note">${loggedInRows} of ${measuredPages.length} rows were measured logged in to WordPress, marked (logged in): those pages also loaded the admin bar and the tools WordPress adds for a logged-in user, which a visitor doesn't get, so they can be slower and heavier than a visitor's.</p>` : ''}
    <div class="pages-measured__scroll">
      <table>
        <thead>
          <tr><th scope="col">Page</th><th scope="col">Viewport</th><th scope="col">LCP</th><th scope="col">CLS</th><th scope="col">Load</th><th scope="col">TTFB</th><th scope="col">HTML</th><th scope="col">Files</th><th scope="col">Console</th><th scope="col">Failed requests</th></tr>
        </thead>
        <tbody>${measuredPages.map(pageRow).join('')}
        </tbody>
      </table>
    </div>
    ${consolePatterns ? `<h3>Console errors and warnings</h3><ul class="patterns">${consolePatterns}</ul>` : ''}
    ${networkPatterns ? `<h3>Failed requests</h3><ul class="patterns">${networkPatterns}</ul>` : ''}
  </section>`
  : '';

// Functional's inventory[] and linkChecks[] come from the page capture and the link checker, like performance's pages[].
const inventory = Array.isArray(report.inventory) ? report.inventory.filter((row) => row && typeof row === 'object') : [];
const listOf = (value) => (Array.isArray(value) ? value.filter((item) => item && typeof item === 'object') : []);
const SHARE_TAGS = { ogTitle: 'og:title', ogDescription: 'og:description', ogImage: 'og:image', twitterCard: 'twitter:card' };
const inventoryRow = (row) => {
  const cells = row.notRead
    ? '<td colspan="6" class="muted">Not read</td>'
    : (() => {
        const h1s = listOf(row.headings).filter((heading) => heading.tag === 'h1' && !heading.hidden).map((heading) => heading.text);
        const hiddenLinks = listOf(row.links).filter((link) => link.hidden).length;
        const noAlt = listOf(row.images).filter((image) => image.alt === null).length;
        const tags = Object.entries(SHARE_TAGS).filter(([key]) => row.meta?.[key]).map(([, name]) => name);
        return `
          <td>${escHtml(row.title ?? '')}</td>
          <td>${h1s.length ? escHtml(h1s.join(' · ')) : '<span class="muted">none</span>'}</td>
          <td class="num">${escHtml(row.counts?.headings ?? '—')}</td>
          <td class="num">${escHtml(row.counts?.links ?? '—')}${hiddenLinks ? ` <span class="muted">(${hiddenLinks} hidden)</span>` : ''}</td>
          <td class="num">${escHtml(row.counts?.images ?? '—')}${noAlt ? ` <span class="muted">(${noAlt} no alt)</span>` : ''}</td>
          <td>${tags.length ? escHtml(tags.join(', ')) : '<span class="muted">none</span>'}</td>`;
      })();
  return `
        <tr>
          <th scope="row">${renderLink(row.url, pathOf(row.url))}</th>
          <td class="nowrap">${escHtml(viewportLabel(row.viewport))}</td>${cells}
        </tr>`;
};
const outline = (row) => `
      <details class="exploration__clean">
        <summary class="exploration__clean-summary">${escHtml(`${pathOf(row.url)} (${viewportLabel(row.viewport)})`)}</summary>
        <div class="exploration__clean-body">
          <h3>Headings</h3>
          <ul>${listOf(row.headings).map((heading) => `<li><code>${escHtml(heading.tag)}</code> ${escHtml(heading.text)}${heading.hidden ? ' <span class="muted">(hidden)</span>' : ''}</li>`).join('') || '<li class="muted">none</li>'}</ul>
          <h3>Links</h3>
          <ul>${listOf(row.links).map((link) => `<li>${escHtml(link.text || '(no text)')} <span class="muted">${escHtml(link.href)}${link.hidden ? ' (hidden)' : ''}</span></li>`).join('') || '<li class="muted">none</li>'}</ul>
        </div>
      </details>`;
const inventorySection = inventory.length
  ? `
  <section class="pages-measured">
    <h2>Pages as loaded</h2>
    <p class="section__intro">Recorded by the browser as each page first loaded at each viewport, not reported by the model. Hidden counts links with no layout box, such as another breakpoint's copy of the menu; no alt counts images with no alt attribute at all, which is different from an empty one. The lists stop at 100 headings, 300 links and 150 images per page.</p>
    <div class="pages-measured__scroll">
      <table>
        <thead>
          <tr><th scope="col">Page</th><th scope="col">Viewport</th><th scope="col">Title</th><th scope="col">H1</th><th scope="col">Headings</th><th scope="col">Links</th><th scope="col">Images</th><th scope="col">Share tags</th></tr>
        </thead>
        <tbody>${inventory.map(inventoryRow).join('')}
        </tbody>
      </table>
    </div>
    ${inventory.filter((row) => !row.notRead).map(outline).join('')}
  </section>`
  : '';

// Bot protection and logins answer an automated check with these, so the link may well work for a visitor; which it is depends on the host, the report's to judge.
const REFUSED = new Set([400, 401, 403, 429, 999]);
const linkChecks = listOf(report.linkChecks);
const linkResult = (check) => (check.outcome === 'checked' ? `HTTP ${check.status}` : check.outcome === 'invalid' ? 'Not a URL' : `${check.outcome === 'skipped' ? 'Skipped' : 'Failed'}${check.reason ? `: ${check.reason}` : ''}`);
const linkNote = (check) => (check.outcome === 'checked' && REFUSED.has(check.status) ? 'Unverified: the site refused the checker (bot protection or a login)' : check.outcome === 'checked' && check.status >= 400 ? 'Broken' : '');
const linkChecksSection = linkChecks.length
  ? `
  <section class="pages-measured">
    <h2>Off-site links checked</h2>
    <p class="section__intro">Each off-site link was requested by kosh's link checker, never opened in the browser, and only its status and where it ended up were kept. A different page there can mean a login or error page.</p>
    <div class="pages-measured__scroll">
      <table>
        <thead>
          <tr><th scope="col">Link</th><th scope="col">Result</th><th scope="col">Ended on</th><th scope="col">Note</th></tr>
        </thead>
        <tbody>${linkChecks.map((check) => `
          <tr>
            <th scope="row">${renderLink(check.url)}</th>
            <td class="nowrap">${escHtml(linkResult(check))}</td>
            <td>${escHtml([check.redirectedTo, check.pathChanged ? 'a different page' : ''].filter(Boolean).join(', ') || (check.outcome === 'checked' ? 'the same page' : '—'))}</td>
            <td>${escHtml(linkNote(check))}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>
  </section>`
  : '';

const openQuestions = listOf(report.openQuestions);
const openQuestionsSection = openQuestions.length
  ? `
  <section class="exploration">
    <h2>Open questions</h2>
    <p class="section__intro">Things that may be problems but that this run couldn't settle, with what would. They aren't counted as findings.</p>
    <div class="exploration__grid">${openQuestions.map((question) => `
      <article class="check">
        <p class="check__what">${escHtml(question.seen)}</p>
        <p class="check__detail">${escHtml(question.why)}</p>
        <p class="check__referred"><strong>Would settle it:</strong> ${escHtml(question.wouldSettle)}</p>
        ${renderPages(question.pages)}
      </article>`).join('')}
    </div>
  </section>`
  : '';

const shop = report.shop && typeof report.shop === 'object' ? report.shop : null;
const BOUNDARY = { same: 'Unchanged', changed: 'Changed', 'not-checked': 'Not checked' };
const blocked = report.ordersBlocked;
const wallNote = !Number.isInteger(blocked) ? ''
  : blocked ? `kosh's checkout wall blocked ${blocked} order-placing request${blocked === 1 ? '' : 's'} during this run.`
    : "No order-placing request reached kosh's checkout wall.";
const shopRow = (label, value) => (value ? `<dt>${escHtml(label)}</dt><dd>${value}</dd>` : '');
const noStoreSection = shop?.noStore ? `
  <section class="methodology">
    <h2>No store found</h2>
    <p>${escHtml(shop.noStore)}</p>
  </section>
` : '';
const shopSection = !shop || shop.noStore ? ''
  : `
  <section class="shop-journey">
    <h2>Shop journey</h2>
    <dl class="meta">
      ${shopRow('Cart / checkout', shop.implementation && escHtml(`${shop.implementation.cart} / ${shop.implementation.checkout}`))}
      ${shopRow('Products', listOf(shop.productsTested).map((product) => `${renderLink(product.url, product.name)} (${escHtml([product.type, product.price].filter(Boolean).join(', '))})`).join('<br>'))}
      ${shopRow('Prices after the first add', shop.cacheBoundary && escHtml(`${BOUNDARY[shop.cacheBoundary.outcome] ?? shop.cacheBoundary.outcome}: ${shop.cacheBoundary.detail}`))}
      ${shopRow('Checkout stop', shop.checkoutStop && escHtml(shop.checkoutStop))}
      ${shopRow('Checkout wall', wallNote && escHtml(wallNote))}
    </dl>
  </section>`;

const TOKENS = {
  bg: '#F8F3FC', surface: '#ffffff', border: '#E3E3E3',
  text: '#353535', muted: '#5D5D5D', accent: '#3D62D3',
  sevCritical: '#D73428', sevHigh: '#F2C243', sevMedium: '#3D62D3', sevLow: '#4BA05B',
  // Fills are tints because 353535 text fails on the full red, blue and green.
  envProdBg: '#EC88AE', envProdFg: '#353535',
  envStagingBg: '#66C0AA', envStagingFg: '#353535',
  envDevBg: '#C8E36B', envDevFg: '#353535',
  envUnspecBg: '#E3E3E3', envUnspecFg: '#5D5D5D',
  checkOkBg: '#C8E36B', checkOkFg: '#353535',
  checkRaisedBg: '#F1B8B4', checkRaisedFg: '#353535',
  checkOpenBg: '#F9E1A1', checkOpenFg: '#353535',
  checkScopeBg: '#BBC8F0', checkScopeFg: '#353535',
  vitalGoodBg: '#ECF5CB', vitalFairBg: '#FCF0D0', vitalPoorBg: '#F5CCC9',
  fontBody: '"Inter", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  fontHeading: 'inherit',
};

const t = TOKENS;

const styles = `
  * { box-sizing: border-box; }
  html { -webkit-text-size-adjust: 100%; }
  body {
    margin: 0;
    background: ${t.bg};
    color: ${t.text};
    font-family: ${t.fontBody};
    font-size: 16px;
    line-height: 1.55;
    overflow-wrap: break-word;
  }
  h1, h2, h3, h4, h5, h6 {
    font-family: ${t.fontHeading};
  }
  .wrap > section { margin: 0 0 3rem; }
  .wrap > section > h2 { font-size: 1.375rem; line-height: 1.3; margin: 0 0 0.5rem; }
  .section__intro { margin: 0 0 1rem; color: ${t.muted}; font-size: 0.9375rem; max-width: 72ch; }
  a { color: ${t.text}; text-decoration: underline; text-underline-offset: 2px; }
  a:hover { text-decoration-thickness: 2px; }
  .wrap {
    max-width: 980px;
    margin: 0 auto;
    padding: 2rem 1.25rem 4rem;
  }
  header.report-head { margin-bottom: 1.5rem; }
  header.report-head h1 {
    font-size: 1.75rem;
    line-height: 1.2;
    margin: 0 0 0.25rem;
  }
  header.report-head .site-url {
    font-size: 1rem;
    color: ${t.muted};
    margin: 0 0 1rem;
    word-break: break-all;
  }
  dl.meta {
    display: grid;
    grid-template-columns: max-content minmax(0, 1fr);
    gap: 0.5rem 1rem;
    margin: 0 0 1.5rem;
    font-size: 0.95rem;
    background: ${t.surface};
    border: 1px solid ${t.border};
    border-radius: 6px;
    padding: 0.875rem 1.125rem;
  }
  dl.meta dt {
    font-weight: 600;
    color: ${t.muted};
    text-transform: uppercase;
    font-size: 0.75rem;
    letter-spacing: 0.04em;
    align-self: center;
  }
  dl.meta dd { margin: 0; align-self: center; }
  .shop-journey dl.meta { margin: 0; }
  .shop-journey dl.meta dt { align-self: start; padding-top: 0.2rem; }
  .env-tag,
  .check__outcome {
    display: inline-block;
    padding: 0.125rem 0.5rem;
    border-radius: 999px;
    font-size: 0.75rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }
  .env-tag--production { background: ${t.envProdBg}; color: ${t.envProdFg}; }
  .env-tag--staging    { background: ${t.envStagingBg}; color: ${t.envStagingFg}; }
  .env-tag--development,
  .env-tag--local      { background: ${t.envDevBg}; color: ${t.envDevFg}; }
  .env-tag--unspecified { background: ${t.envUnspecBg}; color: ${t.envUnspecFg}; }
  .exploration__grid { display: grid; grid-template-columns: minmax(0, 1fr); gap: 0.625rem; }
  .check {
    background: ${t.surface};
    border: 1px solid ${t.border};
    border-radius: 6px;
    padding: 0.875rem 1rem;
  }
  .check__header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
    margin-bottom: 0.5rem;
  }
  .check__outcome--no-issue       { background: ${t.checkOkBg}; color: ${t.checkOkFg}; }
  .check__outcome--finding-raised { background: ${t.checkRaisedBg}; color: ${t.checkRaisedFg}; }
  .check__outcome--inconclusive   { background: ${t.checkOpenBg}; color: ${t.checkOpenFg}; }
  .check__outcome--out-of-scope   { background: ${t.checkScopeBg}; color: ${t.checkScopeFg}; }
  .check__outcome--unknown        { background: ${t.envUnspecBg}; color: ${t.envUnspecFg}; }
  .check__area { font-size: 0.8125rem; color: ${t.muted}; font-weight: 600; }
  .check__what { margin: 0 0 0.375rem; font-weight: 600; }
  .check__detail { margin: 0; color: ${t.muted}; font-size: 0.9375rem; }
  .check__referred { margin: 0.5rem 0 0; font-size: 0.875rem; }
  .check__referred code { background: ${t.bg}; padding: 0.0625rem 0.3125rem; border-radius: 4px; }
  .exploration__clean { margin-top: 0.625rem; }
  .exploration__clean-summary {
    list-style: none;
    cursor: pointer;
    display: flex;
    align-items: center;
    gap: 0.625rem;
    padding: 0.5rem 0.75rem;
    background: ${t.surface};
    border: 1px solid ${t.border};
    border-radius: 6px;
    font-size: 0.875rem;
    font-weight: 600;
    color: ${t.muted};
  }
  .exploration__clean-summary::-webkit-details-marker { display: none; }
  .exploration__clean-summary::after {
    content: "▾";
    transition: transform 0.15s ease;
  }
  .exploration__clean[open] > .exploration__clean-summary::after { transform: rotate(180deg); }
  .exploration__clean-summary:hover { color: ${t.text}; }
  .exploration__clean-body { margin-top: 0.625rem; }
  .severity-grid {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 0.625rem;
  }
  @media (max-width: 640px) {
    .severity-grid { grid-template-columns: repeat(2, 1fr); }
  }
  .sev-card {
    border: 1px solid ${t.border};
    border-radius: 6px;
    padding: 0.875rem 1rem;
    background: ${t.surface};
    display: flex;
    flex-direction: column;
    gap: 0.125rem;
  }
  .sev-card--critical { border-left: 4px solid ${t.sevCritical}; }
  .sev-card--high     { border-left: 4px solid ${t.sevHigh}; }
  .sev-card--medium   { border-left: 4px solid ${t.sevMedium}; }
  .sev-card--low      { border-left: 4px solid ${t.sevLow}; }
  .sev-card__count {
    font-size: 1.75rem;
    font-weight: 700;
    line-height: 1;
  }
  .sev-card__label {
    font-size: 0.875rem;
    color: ${t.muted};
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .severity-block {
    margin: 0 0 0.875rem;
    background: ${t.surface};
    border: 1px solid ${t.border};
    border-radius: 6px;
    overflow: hidden;
  }
  .severity-block--critical { border-left: 4px solid ${t.sevCritical}; }
  .severity-block--high     { border-left: 4px solid ${t.sevHigh}; }
  .severity-block--medium   { border-left: 4px solid ${t.sevMedium}; }
  .severity-block--low      { border-left: 4px solid ${t.sevLow}; }
  .severity-block__header {
    list-style: none;
    cursor: pointer;
    padding: 0.875rem 1.125rem;
    display: flex;
    align-items: center;
    gap: 0.625rem;
  }
  .severity-block__header::-webkit-details-marker { display: none; }
  .severity-block:not(.severity-block--empty) > .severity-block__header::after {
    content: "▾";
    color: ${t.muted};
    font-size: 0.875rem;
    transition: transform 0.15s ease;
  }
  .severity-block[open] > .severity-block__header::after {
    transform: rotate(180deg);
  }
  .severity-block__header h3 {
    margin: 0;
    margin-right: auto;
    font-size: 1rem;
    font-weight: 600;
  }
  .severity-block__count {
    font-size: 0.875rem;
    font-weight: 600;
    color: ${t.muted};
    padding: 0.125rem 0.625rem;
    background: ${t.bg};
    border-radius: 999px;
  }
  .severity-block--empty { margin-bottom: 0.5rem; }
  .severity-block--empty .severity-block__header { cursor: default; padding-block: 0.5rem; }
  .severity-block--empty .severity-block__header h3 { color: ${t.muted}; font-weight: 500; font-size: 0.9375rem; }
  .severity-block__body {
    padding: 0 1.125rem 0.5rem;
  }
  .finding {
    border-top: 1px solid ${t.border};
    padding: 1.5rem 0;
  }
  .severity-block__body > .finding:first-child { border-top: none; padding-top: 0.25rem; }
  .finding__header {
    display: flex;
    align-items: center;
    gap: 0.625rem;
    margin-bottom: 0.375rem;
    flex-wrap: wrap;
  }
  .finding__category {
    margin: 0;
    font-size: 1.0625rem;
    font-weight: 600;
  }
  .finding__device {
    font-size: 0.75rem;
    color: ${t.muted};
    background: ${t.bg};
    padding: 0.125rem 0.5rem;
    border-radius: 999px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .finding__id {
    font-size: 0.8125rem;
    font-weight: 600;
    color: ${t.muted};
    font-variant-numeric: tabular-nums;
  }
  .finding__issue {
    margin: 0 0 0.875rem;
    max-width: 72ch;
  }
  .finding__extra {
    display: grid;
    grid-template-columns: max-content minmax(0, 1fr);
    gap: 0.5rem 1rem;
    margin: 0 0 0.75rem;
    padding: 0.75rem 1rem;
    background: ${t.bg};
    border-radius: 6px;
    font-size: 0.875rem;
  }
  .finding__extra dt {
    color: ${t.muted};
    font-weight: 600;
    font-size: 0.75rem;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    padding-top: 0.125rem;
  }
  .finding__extra dd { margin: 0; max-width: 72ch; }
  details.pages {
    margin: 0.5rem 0;
    font-size: 0.8125rem;
  }
  details.pages summary {
    color: ${t.muted};
    cursor: pointer;
  }
  details.pages ul {
    margin: 0.375rem 0 0 1rem;
    padding: 0;
    word-break: break-all;
  }
  .screenshots {
    margin: 0.75rem 0 0.25rem;
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
    gap: 0.625rem;
  }
  .screenshot {
    margin: 0;
    border: 1px solid ${t.border};
    border-radius: 4px;
    background: ${t.bg};
    overflow: hidden;
  }
  .screenshot img {
    display: block;
    width: 100%;
    height: auto;
    max-height: 320px;
    object-fit: cover;
  }
  .screenshot:has(.screenshot__expand[open]) {
    grid-column: 1 / -1;
  }
  .screenshot__expand summary {
    display: block;
    cursor: zoom-in;
  }
  .screenshot__expand summary::-webkit-details-marker {
    display: none;
  }
  .screenshot__expand summary:focus-visible {
    outline: 2px solid ${t.accent};
    outline-offset: -2px;
  }
  .screenshot__expand[open] summary {
    cursor: zoom-out;
  }
  .screenshot__expand[open] img {
    width: auto;
    max-width: 100%;
    max-height: none;
    margin: 0 auto;
  }
  .screenshot figcaption {
    padding: 0.375rem 0.625rem;
    font-size: 0.75rem;
    color: ${t.muted};
    border-top: 1px solid ${t.border};
    word-break: break-all;
  }
  .methodology {
    background: ${t.surface};
    border: 1px solid ${t.border};
    border-radius: 6px;
    padding: 1.25rem 1.25rem 1.5rem;
    font-size: 0.9375rem;
  }
  .methodology p { margin: 0.5rem 0; max-width: 72ch; }
  .visited-pages {
    margin-top: 1.25rem;
  }
  .visited-pages h3 { font-size: 0.75rem; margin: 0 0 0.5rem; color: ${t.muted}; text-transform: uppercase; letter-spacing: 0.04em; }
  .visited-pages ul {
    margin: 0;
    padding-left: 1rem;
    font-size: 0.8125rem;
    columns: 2 18rem;
    column-gap: 2rem;
  }
  .visited-pages li { break-inside: avoid; padding: 0.0625rem 0; }
  .pages-measured h3 { font-size: 0.75rem; margin: 1.25rem 0 0.5rem; color: ${t.muted}; text-transform: uppercase; letter-spacing: 0.04em; }
  .pages-measured__note { margin: 0 0 0.875rem; padding: 0.5rem 0.75rem; background: ${t.checkOpenBg}; color: ${t.checkOpenFg}; border-radius: 6px; font-size: 0.875rem; }
  .pages-measured__scroll { overflow-x: auto; background: ${t.surface}; border: 1px solid ${t.border}; border-radius: 6px; }
  .pages-measured table { width: 100%; border-collapse: collapse; font-size: 0.8125rem; }
  .pages-measured th, .pages-measured td { padding: 0.5rem 0.625rem; border-bottom: 1px solid ${t.border}; text-align: left; vertical-align: top; }
  .pages-measured thead th { background: ${t.bg}; color: ${t.muted}; font-size: 0.75rem; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; }
  .pages-measured tbody tr:last-child > * { border-bottom: none; }
  .pages-measured tbody th { font-weight: 500; overflow-wrap: anywhere; min-width: 10rem; }
  .pages-measured .num, .pages-measured .nowrap { white-space: nowrap; }
  .page-status { display: table; margin-top: 0.25rem; padding: 0 0.375rem; border-radius: 4px; background: ${t.checkRaisedBg}; color: ${t.checkRaisedFg}; font-weight: 600; }
  .vital { min-width: 6.5rem; }
  .vital--good { background: ${t.vitalGoodBg}; color: ${t.text}; }
  .vital--fair { background: ${t.vitalFairBg}; color: ${t.text}; }
  .vital--poor { background: ${t.vitalPoorBg}; color: ${t.text}; }
  .vital__band { display: block; font-size: 0.6875rem; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; }
  .patterns { margin: 0; padding-left: 1rem; font-size: 0.8125rem; word-break: break-all; }
  .patterns li { margin: 0.25rem 0; }
  .muted { color: ${t.muted}; }
  footer.report-foot {
    margin-top: 2rem;
    padding-top: 1rem;
    border-top: 1px solid ${t.border};
    font-size: 0.8125rem;
    color: ${t.muted};
  }
  footer.report-foot p { margin: 0.25rem 0; }
`;

const envTag = `<span class="env-tag env-tag--${escAttr(environment)}">${escHtml(environment)}</span>`;

const sevCards = severities
  .map((s) => `
    <div class="sev-card sev-card--${s}">
      <span class="sev-card__count">${severityCounts[s]}</span>
      <span class="sev-card__label">${severityLabels[s]}</span>
    </div>
  `)
  .join('');

const findingsBlocks = severities.map(renderSeverityBlock).join('');

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>kosh ${escHtml(runTypesLabel)} QA report — ${escHtml(websiteName)}</title>
<style>${styles}</style>
</head>
<body>
<div class="wrap">
  <header class="report-head">
    <h1>kosh ${escHtml(runTypesLabel)} QA report — ${escHtml(websiteName)}</h1>
    <p class="site-url">${renderLink(report.url)}</p>
    <dl class="meta">
      <dt>Environment</dt><dd>${envTag}</dd>
      <dt>Test date</dt><dd>${escHtml(reportDate)}</dd>
      <dt>Findings</dt><dd>${totalFindings} total</dd>
      <dt>Pages tested</dt><dd>${visitedPages.length || '—'}</dd>
    </dl>
  </header>
${noStoreSection}
  <section class="summary">
    <h2>Findings summary</h2>
    <div class="severity-grid">${sevCards}</div>
  </section>

  <section class="findings-section">
    <h2>Findings</h2>
    ${findingsBlocks}
  </section>
${openQuestionsSection}
${shopSection}
${pagesSection}
${inventorySection}
${linkChecksSection}
${explorationSection}
  <section class="methodology">
    <h2>Methodology</h2>
    ${report.testMethodology ? `<p>${escHtml(report.testMethodology)}</p>` : ''}
    <div class="visited-pages">
      <h3>Visited pages</h3>
      ${visitedPagesList}
    </div>${publishedBlock}
  </section>

  <footer class="report-foot">
    <p>Generated by kosh from <code>${escHtml(inputFile)}</code>.</p>
    ${renderProvenance(report.provenance)}
  </footer>
</div>
</body>
</html>
`;

const timestamp = dated ? new Date(report.timestamp).toISOString().split('T')[0] : 'undated';
const safeName = String(websiteName).toUpperCase().replace(/\s+/g, '_').replace(/[^A-Z0-9_.-]/g, '');
const outputFilename = testTypeLabel
  ? `${safeName}_${testTypeLabel}_QA_REPORT_${timestamp}.html`
  : `${safeName}_QA_REPORT_${timestamp}.html`;

makeReportsDir(reportsDir);

const outputPath = path.join(reportsDir, outputFilename);
fs.writeFileSync(outputPath, html);
// run-qa-report.sh parses this exact "HTML report generated: " prefix — don't reword.
console.log(`HTML report generated: ${outputPath}`);
if (inlinedCount > 0) {
  const bytes = Buffer.byteLength(html);
  const size = bytes < 1048576 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1048576).toFixed(1)} MB`;
  console.log(`Screenshots inlined: ${inlinedCount}, report size ${size}`);
}

// ============================================================
// AEO renderer (HTML output)
// Self-contained: declares its own helpers, extended TOKENS, and styles.
// Consumes the descored AEO report shape — see schemas/qa-report-aeo-schema.json
// and skills/aeo/SKILL.md.
// ============================================================

function renderAeoReport(aeoReport, aeoInputFile, cliTestTypeLabel) {
  // escHtml, escAttr, getWebsiteName, websiteName, environment, reportDate are
  // module-level closures hoisted above the dispatch — see top of file.

  const CRITERION_ORDER = [
    ['technicalHealth',    'Technical Health'],
    ['structuredData',     'Structured Data'],
    ['aeoReadiness',       'AEO Readiness'],
    ['eeatSignals',        'E-E-A-T Signals'],
    ['contentFreshness',   'Content Freshness'],
    ['entityClarity',      'Entity Clarity'],
    ['contentSpecificity', 'Content Specificity'],
    ['llmsTxt',            'llms.txt'],
  ];

  // Lookup so the issue badges + actionable-prompts summaries render the same
  // pretty label the criterion section header uses (e.g. "Structured Data"
  // instead of the raw camelCase "structuredData" key).
  const criterionLabelMap = Object.fromEntries(CRITERION_ORDER);
  const criterionLabel = (key) => criterionLabelMap[key] || key;

  const SIGNAL_LABELS = {
    robotsAndCrawlerAccess: 'robots.txt and AI crawler access',
    noNoindex: 'No noindex on homepage',
    httpsNoMixedContent: 'HTTPS, no mixed content',
    sitemapLastmod: 'Sitemap with valid lastmod dates',
    nojsAccessible: 'Core content accessible without JavaScript',
    canonicalUrls: 'Canonical URLs on homepage and inner pages',
    organizationSchema: 'Organization schema',
    primaryEntitySchema: 'Primary entity schema (content-driven)',
    relevantSchemasApplied: 'Relevant schemas applied (coverage)',
    faqSchema: 'FAQ schema',
    jsonLdFormat: 'Structured-data format (JSON-LD / microdata / RDFa)',
    openGraphTags: 'Open Graph tags complete',
    reviewSchema: 'Review or AggregateRating schema',
    directAnswers: 'Direct answers after headings',
    whoWhatWho: 'Who / what / who content',
    featuredSnippetStructure: 'Featured snippet structure',
    answerCapsules: 'Answer capsules (40–60 words under H2/H3)',
    faqSectionPresent: 'FAQ section present',
    faqSchemaApplied: 'FAQ schema applied',
    questionFramedHeadings: 'Question-framed headings',
    titleAndMetaQuestionMatch: 'Title and meta question-match',
    namedTeamMembers: 'Named individuals with roles',
    authorCredentials: 'Author / staff credentials',
    authorBylines: 'Author bylines with Person schema',
    demonstratedExpertise: 'Demonstrated expertise',
    externalCitations: 'External citations or press',
    certificationBadges: 'Credentialing badges',
    namedExternalRelationships: 'Named external relationships',
    tenureIndicators: 'Tenure indicators',
    copyrightYearCurrent: 'Copyright year current',
    blogNewsRecent: 'Blog / news / featured content (last 6 months)',
    dateStampsOnContent: 'Date stamps on posts or featured items',
    contentUpdateRecency: 'Per-page "Last updated" stamps (last 12 months)',
    sitemapLastmodRecent: 'Sitemap lastmod dates recent',
    recentFeaturedWork: 'Recent featured work',
    currentDomainReferences: 'Current domain references',
    entityIdentifiable: 'Named entity identifiable in one sentence',
    primaryFocusSpecificity: 'Primary focus specificity',
    socialProfileLinks: 'Social profile links in footer',
    geographicMarketClarity: 'Geographic or market clarity',
    consistentIdentity: 'Consistent identity signals',
    primaryOfferingDetail: 'Primary offering detail (what, who, outcome)',
    namedSpecificEntities: 'Named specific entities',
    namedSubjectAreas: 'Named subject areas',
    specificOutcomes: 'Specific outcomes or quantified results',
    passageExtractionQuality: 'Passage extraction quality',
    llmsTxtPresent: 'llms.txt present',
    llmsFullTxtPresent: 'llms-full.txt present',
    llmsTxtContent: 'llms.txt content accurate and specific',
  };

  const SITE_TYPE_LABELS = {
    agency: 'Agency / Service Business',
    ecommerce: 'Ecommerce',
    mediaBlog: 'Media / Blog',
    saas: 'SaaS / Software',
    education: 'Education',
    localBusiness: 'Local Business',
    nonprofit: 'Nonprofit',
    community: 'Community',
    other: 'Other / Unknown',
  };

  const STATUS_LABELS = {
    pass: 'Pass',
    partial: 'Partial',
    fail: 'Fail',
    na: 'N/A',
  };

  const signalLabel = (key) => SIGNAL_LABELS[key] || key;
  const siteTypeLabel = SITE_TYPE_LABELS[aeoReport.siteType] || aeoReport.siteType || 'Other / Unknown';
  const summary = aeoReport.summary || { totalSignals: 0, pass: 0, partial: 0, fail: 0, na: 0 };

  // Visual tokens (extends trunk style; AEO adds pass green, plus reuses sev colors for partial/fail/na pills)
  const T = {
    bg: '#F8FAFC', surface: '#ffffff', border: '#E2E8F0',
    text: '#0F172A', muted: '#64748B', accent: '#7C3AED',
    sevCritical: '#E11D48', sevHigh: '#F97316', sevMedium: '#FBBF24', sevLow: '#0EA5E9',
    // Status colors are tuned to meet WCAG AA contrast (≥4.5:1) in BOTH
    // contexts: white text on the pill background, and the same value used as
    // text on the light .criterion__counts chip background (T.bg). See the
    // contrast table in the PR description for the verified ratios.
    statusPass: '#15803D', statusPartial: '#B45309', statusFail: '#BE123C', statusNa: '#475569',
    envProdBg: '#FECDD3', envProdFg: '#9F1239',
    envStagingBg: '#FDE68A', envStagingFg: '#854D0E',
    envDevBg: '#BAE6FD', envDevFg: '#075985',
    envUnspecBg: '#E2E8F0', envUnspecFg: '#64748B',
    relevanceHighBg: '#DCFCE7', relevanceHighFg: '#166534',
    relevanceMediumBg: '#FEF9C3', relevanceMediumFg: '#854D0E',
    relevanceLowBg: '#E2E8F0', relevanceLowFg: '#475569',
    // relevanceAbsentFg darkened from '#94A3B8' (2.62:1 on absent bg) to meet AA.
    relevanceAbsentBg: '#F1F5F9', relevanceAbsentFg: '#475569',
    fontBody: '"Inter", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
    fontHeading: 'inherit',
  };

  const styles = `
    * { box-sizing: border-box; }
    html { -webkit-text-size-adjust: 100%; }
    body {
      margin: 0;
      background: ${T.bg};
      color: ${T.text};
      font-family: ${T.fontBody};
      font-size: 16px;
      line-height: 1.55;
    }
    h1, h2, h3, h4, h5, h6 { font-family: ${T.fontHeading}; }
    a { color: ${T.accent}; text-decoration: underline; text-underline-offset: 2px; }
    a:hover { text-decoration-thickness: 2px; }
    code { background: ${T.bg}; padding: 0.0625rem 0.375rem; border-radius: 3px; font-size: 0.875em; }
    .wrap { max-width: 980px; margin: 0 auto; padding: 2rem 1.25rem 4rem; }
    header.report-head { margin-bottom: 1.5rem; }
    header.report-head h1 { font-size: 1.75rem; line-height: 1.2; margin: 0 0 0.25rem; }
    header.report-head .site-url { font-size: 1rem; color: ${T.muted}; margin: 0 0 1rem; word-break: break-all; }
    dl.meta {
      display: grid; grid-template-columns: max-content 1fr; gap: 0.5rem 1rem;
      margin: 0 0 1.5rem; font-size: 0.95rem;
      background: ${T.surface}; border: 1px solid ${T.border}; border-radius: 6px;
      padding: 0.875rem 1.125rem;
    }
    dl.meta dt {
      font-weight: 600; color: ${T.muted}; text-transform: uppercase;
      font-size: 0.75rem; letter-spacing: 0.04em; align-self: center;
    }
    dl.meta dd { margin: 0; align-self: center; }
    .env-tag {
      display: inline-block; padding: 0.125rem 0.5rem; border-radius: 999px;
      font-size: 0.75rem; font-weight: 600; text-transform: uppercase; letter-spacing: 0.05em;
    }
    .env-tag--production { background: ${T.envProdBg}; color: ${T.envProdFg}; }
    .env-tag--staging    { background: ${T.envStagingBg}; color: ${T.envStagingFg}; }
    .env-tag--development, .env-tag--local { background: ${T.envDevBg}; color: ${T.envDevFg}; }
    .env-tag--unspecified { background: ${T.envUnspecBg}; color: ${T.envUnspecFg}; }
    .site-type {
      display: inline-block; padding: 0.125rem 0.5rem; border-radius: 999px;
      background: ${T.bg}; color: ${T.text}; font-size: 0.75rem; font-weight: 600;
      text-transform: uppercase; letter-spacing: 0.05em;
    }
    .site-type__confidence { color: ${T.muted}; font-weight: 500; text-transform: none; letter-spacing: 0; }
    .rationale { color: ${T.muted}; font-style: italic; font-size: 0.9em; }

    .summary { margin-bottom: 2rem; }
    .summary h2 { font-size: 1.125rem; margin: 0 0 0.625rem; }

    .status-grid {
      display: grid; grid-template-columns: repeat(4, 1fr); gap: 0.625rem; margin-bottom: 1rem;
    }
    @media (max-width: 640px) { .status-grid { grid-template-columns: repeat(2, 1fr); } }
    .status-card {
      border: 1px solid ${T.border}; border-radius: 6px; padding: 0.875rem 1rem;
      background: ${T.surface}; display: flex; flex-direction: column; gap: 0.125rem;
    }
    .status-card--pass    { border-left: 4px solid ${T.statusPass}; }
    .status-card--partial { border-left: 4px solid ${T.statusPartial}; }
    .status-card--fail    { border-left: 4px solid ${T.statusFail}; }
    .status-card--na      { border-left: 4px solid ${T.statusNa}; }
    .status-card__count { font-size: 1.75rem; font-weight: 700; line-height: 1; }
    .status-card__label { font-size: 0.875rem; color: ${T.muted}; text-transform: uppercase; letter-spacing: 0.04em; }

    .severity-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 0.625rem; }
    @media (max-width: 640px) { .severity-grid { grid-template-columns: repeat(2, 1fr); } }
    .sev-card {
      border: 1px solid ${T.border}; border-radius: 6px; padding: 0.875rem 1rem;
      background: ${T.surface}; display: flex; flex-direction: column; gap: 0.125rem;
    }
    .sev-card--critical { border-left: 4px solid ${T.sevCritical}; }
    .sev-card--high     { border-left: 4px solid ${T.sevHigh}; }
    .sev-card--medium   { border-left: 4px solid ${T.sevMedium}; }
    .sev-card--low      { border-left: 4px solid ${T.sevLow}; }
    .sev-card__count { font-size: 1.75rem; font-weight: 700; line-height: 1; }
    .sev-card__label { font-size: 0.875rem; color: ${T.muted}; text-transform: uppercase; letter-spacing: 0.04em; }

    .criterion {
      margin: 0 0 0.875rem; background: ${T.surface}; border: 1px solid ${T.border};
      border-radius: 6px; overflow: hidden;
    }
    .criterion__header {
      list-style: none; cursor: pointer; padding: 0.875rem 1.125rem;
      display: flex; align-items: center; gap: 0.625rem; flex-wrap: wrap;
    }
    .criterion__header::-webkit-details-marker { display: none; }
    .criterion > .criterion__header::after {
      content: "▾"; color: ${T.muted}; font-size: 0.875rem; transition: transform 0.15s ease;
    }
    .criterion[open] > .criterion__header::after { transform: rotate(180deg); }
    .criterion__title { margin: 0; margin-right: auto; font-size: 1rem; font-weight: 600; }
    .criterion__counts { font-size: 0.8125rem; color: ${T.muted}; display: flex; gap: 0.375rem; }
    .criterion__counts span { padding: 0.0625rem 0.375rem; border-radius: 4px; background: ${T.bg}; }
    .criterion__counts .pass-count { color: ${T.statusPass}; }
    .criterion__counts .partial-count { color: ${T.statusPartial}; }
    .criterion__counts .fail-count { color: ${T.statusFail}; }
    .criterion__counts .na-count { color: ${T.statusNa}; }
    .criterion__body { padding: 0 1.125rem 0.875rem; }
    .signal-table { width: 100%; border-collapse: collapse; font-size: 0.875rem; }
    .signal-table th, .signal-table td {
      border-top: 1px solid ${T.border}; padding: 0.5rem 0.5rem; text-align: left; vertical-align: top;
    }
    .signal-table th {
      font-weight: 600; color: ${T.muted}; text-transform: uppercase;
      font-size: 0.6875rem; letter-spacing: 0.04em; border-top: none;
    }
    .signal-table tr:first-child td { border-top: none; }
    .signal-table .signal-name { font-weight: 500; }
    .signal-table .signal-notes { color: ${T.text}; }
    .status-pill {
      display: inline-block; padding: 0.0625rem 0.5rem; border-radius: 999px;
      font-size: 0.75rem; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em;
      color: #fff;
    }
    /* White text on each darker palette token; AA contrast verified for all four. */
    .status-pill--pass    { background: ${T.statusPass}; }
    .status-pill--partial { background: ${T.statusPartial}; }
    .status-pill--fail    { background: ${T.statusFail}; }
    .status-pill--na      { background: ${T.statusNa}; }
    .status-pill--unknown { background: ${T.statusNa}; }

    .schema-relevance { margin: 1rem 0 2rem; }
    .schema-relevance h2 { font-size: 1.125rem; margin: 0 0 0.5rem; }
    .schema-relevance p.muted { margin: 0 0 0.75rem; font-size: 0.875rem; }
    .relevance-table { width: 100%; border-collapse: collapse; font-size: 0.875rem; background: ${T.surface}; border: 1px solid ${T.border}; border-radius: 6px; overflow: hidden; }
    .relevance-table td { padding: 0.5rem 0.875rem; border-top: 1px solid ${T.border}; }
    .relevance-table tr:first-child td { border-top: none; }
    .relevance-table .schema-name { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.8125rem; }
    .relevance-pill {
      display: inline-block; padding: 0.0625rem 0.5rem; border-radius: 999px;
      font-size: 0.75rem; font-weight: 600;
    }
    .relevance-pill--high    { background: ${T.relevanceHighBg}; color: ${T.relevanceHighFg}; }
    .relevance-pill--medium  { background: ${T.relevanceMediumBg}; color: ${T.relevanceMediumFg}; }
    .relevance-pill--low     { background: ${T.relevanceLowBg}; color: ${T.relevanceLowFg}; }
    .relevance-pill--absent  { background: ${T.relevanceAbsentBg}; color: ${T.relevanceAbsentFg}; }

    .findings-section h2 { font-size: 1.125rem; margin: 0 0 1rem; }
    .severity-block {
      margin: 0 0 0.875rem; background: ${T.surface}; border: 1px solid ${T.border};
      border-radius: 6px; overflow: hidden;
    }
    .severity-block--critical { border-left: 4px solid ${T.sevCritical}; }
    .severity-block--high     { border-left: 4px solid ${T.sevHigh}; }
    .severity-block--medium   { border-left: 4px solid ${T.sevMedium}; }
    .severity-block--low      { border-left: 4px solid ${T.sevLow}; }
    .severity-block__header {
      list-style: none; cursor: pointer; padding: 0.875rem 1.125rem;
      display: flex; align-items: center; gap: 0.625rem;
    }
    .severity-block__header::-webkit-details-marker { display: none; }
    .severity-block:not(.severity-block--empty) > .severity-block__header::after {
      content: "▾"; color: ${T.muted}; font-size: 0.875rem; transition: transform 0.15s ease;
    }
    .severity-block[open] > .severity-block__header::after { transform: rotate(180deg); }
    .severity-block__header h3 { margin: 0; margin-right: auto; font-size: 1rem; font-weight: 600; }
    .severity-block__count {
      font-size: 0.875rem; font-weight: 600; color: ${T.muted};
      padding: 0.125rem 0.625rem; background: ${T.bg}; border-radius: 999px;
    }
    .severity-block--empty .severity-block__header { cursor: default; }
    .severity-block--empty .severity-block__empty-message {
      margin: 0; padding: 0 1.125rem 0.875rem; color: ${T.muted}; font-size: 0.875rem; font-style: italic;
    }
    .severity-block__body { padding: 0 1.125rem 0.5rem; }
    .finding { border-top: 1px solid ${T.border}; padding: 1rem 0; }
    .severity-block__body > .finding:first-child { border-top: none; padding-top: 0.25rem; }
    .finding__header { display: flex; align-items: center; gap: 0.75rem; margin-bottom: 0.25rem; flex-wrap: wrap; }
    .finding__signal { margin: 0; font-size: 0.95rem; font-weight: 600; }
    .finding__criterion {
      font-size: 0.75rem; color: ${T.muted}; background: ${T.bg};
      padding: 0.125rem 0.5rem; border-radius: 999px;
    }
    .finding__issue { margin: 0.375rem 0; font-size: 0.95rem; }
    .finding__impact { margin: 0.375rem 0; font-size: 0.875rem; color: ${T.text}; }
    .finding__effort { margin: 0.375rem 0; font-size: 0.8125rem; color: ${T.muted}; }
    .finding__effort .effort-tag {
      display: inline-block; padding: 0.0625rem 0.4375rem; border-radius: 999px;
      font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em;
      font-size: 0.6875rem; background: ${T.bg}; color: ${T.text}; margin-right: 0.375rem;
    }

    .actionable-prompts { margin-top: 2rem; }
    .actionable-prompts h2 { font-size: 1.125rem; margin: 0 0 0.5rem; }
    .actionable-prompts p.muted { margin: 0 0 1rem; font-size: 0.875rem; }
    .prompt-block {
      margin: 0 0 1rem; background: ${T.surface}; border: 1px solid ${T.border};
      border-radius: 6px; padding: 0.875rem 1.125rem;
    }
    .prompt-block summary { cursor: pointer; font-weight: 600; font-size: 0.95rem; }
    .prompt-block__body { margin-top: 0.625rem; font-size: 0.875rem; }
    .prompt-block__body p { margin: 0.375rem 0; }
    .prompt-block__prompt {
      background: ${T.bg}; border: 1px solid ${T.border}; border-radius: 4px;
      padding: 0.625rem 0.75rem; margin-top: 0.5rem;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.8125rem;
      white-space: pre-wrap; word-break: break-word;
    }

    .methodology {
      margin-top: 2rem; background: ${T.surface}; border: 1px solid ${T.border};
      border-radius: 6px; padding: 1rem 1.125rem; font-size: 0.875rem;
    }
    .methodology h2 { font-size: 1rem; margin: 0 0 0.5rem; }
    .methodology p { margin: 0.5rem 0; }
    .visited-pages { margin-top: 1rem; }
    .visited-pages h3 {
      font-size: 0.875rem; margin: 0 0 0.375rem; color: ${T.muted};
      text-transform: uppercase; letter-spacing: 0.04em;
    }
    .visited-pages ul { margin: 0; padding-left: 1rem; font-size: 0.8125rem; word-break: break-all; }
    .muted { color: ${T.muted}; }
    footer.report-foot {
      margin-top: 2rem; padding-top: 1rem; border-top: 1px solid ${T.border};
      font-size: 0.8125rem; color: ${T.muted};
    }
    footer.report-foot p { margin: 0.25rem 0; }
  `;

  const envTag = `<span class="env-tag env-tag--${escAttr(environment)}">${escHtml(environment)}</span>`;

  const siteTypeTag = `<span class="site-type">${escHtml(siteTypeLabel)}${aeoReport.siteTypeConfidence
    ? ` <span class="site-type__confidence">(${escHtml(aeoReport.siteTypeConfidence)})</span>`
    : ''}</span>${aeoReport.siteTypeRationale ? ` <span class="rationale">— ${escHtml(aeoReport.siteTypeRationale)}</span>` : ''}`;

  // Status summary cards (pass / partial / fail / na)
  const statusCards = ['pass', 'partial', 'fail', 'na']
    .map((s) => `
      <div class="status-card status-card--${s}">
        <span class="status-card__count">${summary[s] || 0}</span>
        <span class="status-card__label">${STATUS_LABELS[s]}</span>
      </div>
    `)
    .join('');

  // Severity summary cards (critical / high / medium / low)
  const severities = ['critical', 'high', 'medium', 'low'];
  const severityLabels = { critical: 'Critical', high: 'High priority', medium: 'Medium priority', low: 'Low priority' };
  const severityCounts = Object.fromEntries(
    severities.map((s) => [s, (aeoReport.issues?.[s] || []).length])
  );
  const sevCards = severities.map((s) => `
    <div class="sev-card sev-card--${s}">
      <span class="sev-card__count">${severityCounts[s]}</span>
      <span class="sev-card__label">${severityLabels[s]}</span>
    </div>
  `).join('');

  // Per-criterion sections with signal status tables
  const renderCriterionBlock = ([key, label]) => {
    const c = aeoReport.criteria?.[key];
    if (!c) return '';
    const signals = c.signals || {};
    const signalKeys = Object.keys(signals);
    const counts = { pass: 0, partial: 0, fail: 0, na: 0 };
    signalKeys.forEach((k) => {
      const st = signals[k] && signals[k].status;
      if (counts[st] !== undefined) counts[st]++;
    });

    const headerCounts = `
      <span class="criterion__counts">
        <span class="pass-count">${counts.pass} pass</span>
        <span class="partial-count">${counts.partial} partial</span>
        <span class="fail-count">${counts.fail} fail</span>
        ${counts.na ? `<span class="na-count">${counts.na} N/A</span>` : ''}
      </span>
    `;

    if (signalKeys.length === 0) {
      return `
        <details class="criterion" open>
          <summary class="criterion__header">
            <h3 class="criterion__title">${escHtml(label)}</h3>
            ${headerCounts}
          </summary>
          <div class="criterion__body"><p class="muted">No signal data recorded.</p></div>
        </details>
      `;
    }

    const VALID_STATUSES = new Set(['pass', 'partial', 'fail', 'na']);
    const rows = signalKeys.map((sk) => {
      const sig = signals[sk] || {};
      const status = VALID_STATUSES.has(sig.status) ? sig.status : 'unknown';
      return `
        <tr>
          <td class="signal-name">${escHtml(signalLabel(sk))}</td>
          <td><span class="status-pill status-pill--${escAttr(status)}">${escHtml(STATUS_LABELS[status] || status)}</span></td>
          <td class="signal-notes">${escHtml(sig.notes || '—')}</td>
        </tr>
      `;
    }).join('');

    return `
      <details class="criterion" open>
        <summary class="criterion__header">
          <h3 class="criterion__title">${escHtml(label)}</h3>
          ${headerCounts}
        </summary>
        <div class="criterion__body">
          <table class="signal-table">
            <thead>
              <tr><th>Signal</th><th>Status</th><th>Notes</th></tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </details>
    `;
  };
  const criteriaBlocks = CRITERION_ORDER.map(renderCriterionBlock).join('');

  // Schema relevance table
  const applicableSchemas = aeoReport.technicalNotes?.applicableSchemas || {};
  const relevanceOrder = { high: 0, medium: 1, low: 2, absent: 3 };
  const relevanceLabels = { high: 'High', medium: 'Medium', low: 'Low', absent: 'Absent' };
  const relevanceRows = Object.entries(applicableSchemas)
    .sort((a, b) => (relevanceOrder[a[1]] ?? 9) - (relevanceOrder[b[1]] ?? 9))
    .map(([schema, rel]) => `
      <tr>
        <td class="schema-name">${escHtml(schema)}</td>
        <td><span class="relevance-pill relevance-pill--${escAttr(rel)}">${escHtml(relevanceLabels[rel] || rel)}</span></td>
      </tr>
    `).join('');
  const schemaRelevanceSection = relevanceRows ? `
    <section class="schema-relevance">
      <h2>Schema relevance (Phase 0.4)</h2>
      <p class="muted">What schema types this site's content suggests, and the relevance level the skill detected. Drives the <code>primaryEntitySchema</code> and <code>relevantSchemasApplied</code> evaluation.</p>
      <table class="relevance-table"><tbody>${relevanceRows}</tbody></table>
    </section>
  ` : '';

  // Issues by severity
  const renderAeoFinding = (issue, index) => {
    const sigLabel = signalLabel(issue.signal);
    const effortRationale = issue.effortRationale ? ` <span class="rationale">— ${escHtml(issue.effortRationale)}</span>` : '';
    const pagesList = (issue.pages && issue.pages.length)
      ? `<details class="pages"><summary>${issue.pages.length} page${issue.pages.length === 1 ? '' : 's'}</summary><ul>${issue.pages.map((p) => `<li>${renderLink(p)}</li>`).join('')}</ul></details>`
      : '';
    return `
      <article class="finding" id="aeo-finding-${index}">
        <header class="finding__header">
          <h4 class="finding__signal">${escHtml(sigLabel)}</h4>
          <span class="finding__criterion">${escHtml(criterionLabel(issue.criterion || ''))}</span>
        </header>
        <p class="finding__issue">${escHtml(issue.issue)}</p>
        <p class="finding__impact"><strong>Impact:</strong> ${escHtml(issue.impact)}</p>
        <p class="finding__effort"><span class="effort-tag">Effort: ${escHtml(issue.effort || 'unknown')}</span>${effortRationale}</p>
        ${pagesList}
      </article>
    `;
  };
  const renderAeoSeverityBlock = (sev) => {
    const findings = aeoReport.issues?.[sev] || [];
    const count = findings.length;
    const label = severityLabels[sev];
    if (count === 0) {
      return `
        <section class="severity-block severity-block--${sev} severity-block--empty">
          <header class="severity-block__header">
            <h3>${label}</h3><span class="severity-block__count">0</span>
          </header>
          <p class="severity-block__empty-message">No ${sev} findings.</p>
        </section>
      `;
    }
    const rendered = findings.map((f, i) => renderAeoFinding(f, `${sev}-${i}`)).join('');
    return `
      <details class="severity-block severity-block--${sev}" open>
        <summary class="severity-block__header">
          <h3>${label}</h3><span class="severity-block__count">${count}</span>
        </summary>
        <div class="severity-block__body">${rendered}</div>
      </details>
    `;
  };
  const findingsBlocks = severities.map(renderAeoSeverityBlock).join('');

  // Actionable prompts
  const prompts = aeoReport.actionablePrompts || [];
  const promptsSection = prompts.length === 0 ? `
    <section class="actionable-prompts">
      <h2>Actionable Claude prompts</h2>
      <p class="muted">All signals at status <code>pass</code> or <code>N/A</code> — no prompts to surface.</p>
    </section>
  ` : `
    <section class="actionable-prompts">
      <h2>Actionable Claude prompts</h2>
      <p class="muted">Each signal at status <code>fail</code> or <code>partial</code> has a ready-to-use prompt the site owner can paste into Claude to start fixing the gap.</p>
      ${prompts.map((p, i) => `
        <details class="prompt-block" ${i === 0 ? 'open' : ''}>
          <summary>${i + 1}. ${escHtml(signalLabel(p.signal))} <span class="muted">(${escHtml(criterionLabel(p.criterion))})</span></summary>
          <div class="prompt-block__body">
            <p><strong>Issue:</strong> ${escHtml(p.issue)}</p>
            <p><strong>Impact:</strong> ${escHtml(p.impact)}</p>
            <div class="prompt-block__prompt">${escHtml(p.prompt)}</div>
          </div>
        </details>
      `).join('')}
    </section>
  `;

  // Visited pages list
  const visitedPages = Array.isArray(aeoReport.visitedPages) ? aeoReport.visitedPages : [];
  const visitedPagesList = visitedPages.length
    ? `<ul>${visitedPages.map((p) => `<li>${renderLink(p)}</li>`).join('')}</ul>`
    : '<p class="muted">Not recorded.</p>';

  // Technical notes
  const tn = aeoReport.technicalNotes || {};
  const technicalNotesItems = [];
  if (typeof tn.httpsActive === 'boolean') technicalNotesItems.push(`<li>HTTPS active: ${tn.httpsActive ? 'yes' : 'no'}</li>`);
  if (typeof tn.mixedContentCount === 'number') technicalNotesItems.push(`<li>Mixed content count: ${tn.mixedContentCount}</li>`);
  if (typeof tn.javascriptRequired === 'boolean') technicalNotesItems.push(`<li>JavaScript required for core content: ${tn.javascriptRequired ? 'yes' : 'no'}</li>`);
  if (tn.robotsTxt) technicalNotesItems.push(`<li>robots.txt: ${escHtml(tn.robotsTxt)}</li>`);
  if (tn.sitemapUrl) technicalNotesItems.push(`<li>Sitemap: ${renderLink(tn.sitemapUrl)}</li>`);
  if (typeof tn.llmsTxtFound === 'boolean') technicalNotesItems.push(`<li>llms.txt found: ${tn.llmsTxtFound ? 'yes' : 'no'}</li>`);
  if (typeof tn.llmsFullTxtFound === 'boolean') technicalNotesItems.push(`<li>llms-full.txt found: ${tn.llmsFullTxtFound ? 'yes' : 'no'}</li>`);
  if (tn.cmsDetected) technicalNotesItems.push(`<li>CMS detected: ${escHtml(tn.cmsDetected)}</li>`);
  const technicalNotesHtml = technicalNotesItems.length
    ? `<ul>${technicalNotesItems.join('')}</ul>`
    : '<p class="muted">No technical notes recorded.</p>';

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>kosh AEO report — ${escHtml(websiteName)}</title>
<style>${styles}</style>
</head>
<body>
<div class="wrap">
  <header class="report-head">
    <h1>kosh AEO report — ${escHtml(websiteName)}</h1>
    <p class="site-url">${renderLink(aeoReport.url)}</p>
    <dl class="meta">
      <dt>Environment</dt><dd>${envTag}</dd>
      <dt>Site type</dt><dd>${siteTypeTag}</dd>
      <dt>Test date</dt><dd>${escHtml(reportDate)}</dd>
      <dt>Pages tested</dt><dd>${visitedPages.length ?? '—'}</dd>
      <dt>Rubric version</dt><dd>${escHtml(aeoReport.aeoRubricVersion || '—')}</dd>
    </dl>
  </header>

  <section class="summary">
    <h2>Signal evaluation</h2>
    <div class="status-grid">${statusCards}</div>
    <p class="muted">Across all ${summary.totalSignals ?? '—'} signals.</p>
    <h2 style="margin-top:1.5rem;">Findings summary</h2>
    <div class="severity-grid">${sevCards}</div>
  </section>

  <section class="findings-section">
    <h2>Detailed findings by criterion</h2>
    ${criteriaBlocks}
  </section>

  ${schemaRelevanceSection}

  <section class="findings-section">
    <h2>Issues by priority</h2>
    ${findingsBlocks}
  </section>

  ${promptsSection}

  <section class="methodology">
    <h2>Technical notes</h2>
    ${technicalNotesHtml}
    <div class="visited-pages">
      <h3>Visited pages</h3>
      ${visitedPagesList}
    </div>
    <p class="muted" style="margin-top:1rem;">Rubric: AEO ${escHtml(aeoReport.aeoRubricVersion || '?')} — 49 signals across 8 criteria, status-based evaluation (no scoring), site-type-aware.</p>
  </section>

  <footer class="report-foot">
    <p>Generated by kosh from <code>${escHtml(aeoInputFile)}</code>.</p>
    <p>Test type: AEO / AI Mode</p>
    ${renderProvenance(aeoReport.provenance)}
  </footer>
</div>
</body>
</html>
`;

  // Output file
  const parsedTimestamp = aeoReport.timestamp ? new Date(aeoReport.timestamp) : null;
  const aeoTimestamp = (parsedTimestamp && !Number.isNaN(parsedTimestamp.getTime()))
    ? parsedTimestamp.toISOString().split('T')[0]
    : new Date().toISOString().split('T')[0];
  let safeName = String(websiteName).toUpperCase().replace(/\s+/g, '_').replace(/[^A-Z0-9_.-]/g, '');
  if (!safeName) {
    // Non-ASCII websiteName (e.g. CJK characters) — derive a slug from the URL hostname so the file is identifiable.
    try {
      const host = new URL(aeoReport.url || '').hostname.replace(/^www\./, '');
      safeName = host.toUpperCase().replace(/[^A-Z0-9_.-]/g, '_') || 'SITE';
    } catch {
      safeName = 'SITE';
    }
  }
  const filenameTag = cliTestTypeLabel || 'AEO';
  const aeoOutputFilename = `${safeName}_${filenameTag}_QA_REPORT_${aeoTimestamp}.html`;
  makeReportsDir(reportsDir);

  const aeoOutputPath = path.join(reportsDir, aeoOutputFilename);
  fs.writeFileSync(aeoOutputPath, html);
  // run-qa-report.sh parses this exact "HTML report generated: " prefix — don't reword.
  console.log(`HTML report generated: ${aeoOutputPath}`);
}
