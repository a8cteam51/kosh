const fs = require('fs');
const path = require('path');
const { uncovered } = require('./page-capture.js');
const { captureFile } = require('../collectors/capture.js');

const SCHEMAS = path.join(__dirname, '../schemas');
const DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/i;

// Only a schema file that declares $schema is JSON Schema; the rest are still example documents.
function schemaFor(type) {
  const file = path.join(SCHEMAS, `qa-report-${type}-schema.json`);
  if (!fs.existsSync(file)) return null;
  const schema = JSON.parse(fs.readFileSync(file, 'utf8'));
  return schema.$schema ? schema : null;
}

// Date.parse rolls Feb 30 over to Mar 2 and accepts 24:00, so the day and hour are checked here.
function isDateTime(value) {
  const match = DATE_TIME.exec(value);
  if (!match || Number.isNaN(Date.parse(value))) return false;
  const [, year, month, day, hour] = match.map(Number);
  return hour < 24 && day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function describe(error) {
  const { additionalProperty, allowedValues, allowedValue } = error.params;
  const detail = additionalProperty ?? allowedValues?.join(', ') ?? allowedValue;
  return `${error.instancePath || '/'} ${error.message}${detail === undefined ? '' : `: ${detail}`}`;
}

// null when the type has no JSON Schema yet, otherwise every mismatch (empty when valid).
function validate(report, type) {
  const schema = schemaFor(type);
  if (!schema) return null;
  // Required here, not at the top, so types that are never validated render without ajv installed.
  const Ajv = require('ajv');
  const ajv = new Ajv({ allErrors: true, strict: true });
  // URL.canParse trims surrounding whitespace, so whitespace is rejected first.
  ajv.addFormat('uri', (value) => !/\s/.test(value) && URL.canParse(value));
  ajv.addFormat('date-time', isDateTime);
  const check = ajv.compile(schema);
  return check(report) ? [] : check.errors.map(describe);
}

// Only the performance skill records pages[], or console and network data before it; the renderer's title uses the same test.
function looksLikePerformance(report) {
  return Array.isArray(report.pages) || ['mobile', 'desktop'].some((viewport) => report[viewport]?.console || report[viewport]?.network);
}

// The content markers count alongside any flag, so leaving a flag out or passing the wrong one can't skip the check.
function typesFor(flags, report) {
  const types = new Set(flags.map((flag) => flag.replace(/^--/, '')));
  if (report.mode === 'aeo') types.add('aeo');
  if (report.shop) types.add('shop');
  if (looksLikePerformance(report)) types.add('performance');
  return [...types];
}

function checkReport(report, reportPath, types) {
  if (types.length === 0) console.log('Schema: no test type given, not validated.');
  let ok = true;

  for (const type of types) {
    const schemaPath = path.join(SCHEMAS, `qa-report-${type}-schema.json`);
    let errors;
    try {
      errors = validate(report, type);
    } catch (error) {
      ok = false;
      console.error(error.code === 'MODULE_NOT_FOUND'
        ? `✗ ajv is not installed: run \`npm ci --prefix "${path.dirname(SCHEMAS)}"\`, then re-run.`
        : `✗ Could not validate against ${schemaPath}: ${error.message}\nThis is a problem with kosh, not with the report: leave the JSON as it is and tell the user.`);
      continue;
    }

    if (errors === null) {
      console.log(`Schema: no JSON Schema for ${type} yet, not validated.`);
    } else if (errors.length === 0) {
      console.log(`✓ Schema: valid against ${schemaPath}`);
      // Performance's pages[] and functional's inventory[] are the merge's, built from the page capture.
      const field = { performance: 'pages', functional: 'inventory' }[type];
      const rows = field && Array.isArray(report[field]) ? report[field] : null;
      const missing = rows ? uncovered(report.visitedPages, rows) : [];
      // The merge writes captureSha256 with every list it builds, so rows without one came from the model.
      if (rows?.length && !report.provenance?.captureSha256) {
        ok = false;
        console.error(`✗ ${field}[] has rows the page capture didn't write. ${path.join(__dirname, 'run-qa-report.sh')} builds them from the browser's record, and only for ${path.join(path.dirname(captureFile()), `qa-report-${type}.json`)}: save the report there without ${field}[], and re-run.`);
      } else if (!report.provenance?.captureSha256 && (type === 'functional' ? report.published || report.linkChecks?.length : type === 'shop' && report.ordersBlocked !== undefined)) {
        ok = false;
        const added = type === 'shop' ? 'ordersBlocked' : report.published ? 'published' : 'linkChecks[]';
        console.error(`✗ ${added} came without a page capture. ${path.join(__dirname, 'run-qa-report.sh')} adds it only to a report it merged from this session's capture, at ${path.join(path.dirname(captureFile()), `qa-report-${type}.json`)}. If a "no page capture" warning came first, restart Claude Code and run the skill again; otherwise save the report there without ${added}, and re-run.`);
      } else if (missing.length) {
        ok = false;
        console.error(`✗ visitedPages lists pages the browser has no record of loading:\n${missing.map((url) => `  ${url}`).join('\n')}\nLoad each in the browser and re-run, or take it out of visitedPages if this run didn't test it.`);
      }
    } else {
      ok = false;
      console.error(`✗ ${reportPath} does not match ${schemaPath}:\n${errors.map((e) => `  ${e}`).join('\n')}\nFix these fields in ${reportPath}, then re-run.`);
    }
  }

  if (!ok) console.error('Nothing was rendered.');
  return ok;
}

module.exports = { checkReport, isDateTime, looksLikePerformance, schemaFor, typesFor, validate };
