import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { applyCorrections } from './corrections.js';
import { createWorkbookDataset } from '../../packages/application/workbook-history.js';

function staleSource() {
  throw Object.assign(new Error('Private verification source is stale'), { code: 'STALE_SOURCE' });
}

export function workbookRows(report) {
  return report.sheets.map(sheet => {
    const c = sheet.cells, value = key => String(c[key].value);
    return { sheet: sheet.sheet, label: `Worksheet ${sheet.sheet}`, input: {
      rooms: [[2, 3], [4], [5]].map((rows, i) => ({ id: `room-${i}`, residents: rows.map(row => ({ id: `p${row}`, days: String(Number(value(`C${row}`))) })) })),
      bills: Object.fromEntries([
        ['electricity', 'B9', 'C9'], ['water', 'D9', 'E9'], ['gas', 'F9', 'G9'], ['refuse', 'H9', 'I9'],
      ].map(([key, from, to]) => [key, { amount: value(from), multiplier: c[to].formula.split('*')[1] }])
        .concat([['internet', { amount: value('A11'), multiplier: '1' }]])),
    }, expected: { rooms: [2, 4, 5].map(row => Number(value(`J${row}`))), total: Number(value('J10')) } };
  });
}

export function allowLocalRequest(req) {
  const host = req.headers.host;
  return req.method === 'GET' && /^127\.0\.0\.1:\d+$/.test(host || '')
    && ['127.0.0.1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
    && req.headers['x-local-verification'] === '1'
    && (!req.headers.origin || req.headers.origin === `http://${host}`)
    && (!req.headers['sec-fetch-site'] || req.headers['sec-fetch-site'] === 'same-origin');
}

/** One verified local source reader, shared by the developer view and normal history. */
export function loadPrivateWorkbook({ named = false } = {}) {
  const root = new URL('../../', import.meta.url);
  const report = JSON.parse(readFileSync(new URL('.private/verification/workbook.json', root), 'utf8'));
  const hash = createHash('sha256').update(readFileSync(new URL('Fees calculation (1).xlsx', root))).digest('hex');
  if (hash !== report.sha256) staleSource();
  const rows = workbookRows(report);
  const audit = JSON.parse(readFileSync(new URL('.private/verification/corrections.json', root), 'utf8'));
  const archiveHash = createHash('sha256').update(readFileSync(new URL('lakeGrande.zip', root))).digest('hex');
  if (audit.archiveSha256 !== archiveHash || audit.sourceSha256 !== hash) staleSource();
  let correctedReport;
  try { correctedReport = applyCorrections(report, audit); }
  catch (cause) { if (cause.message === 'Correction old value mismatch') staleSource(); throw cause; }
  const correctedRows = workbookRows(correctedReport);
  for (const row of rows) {
    const evidence = audit.worksheets.find(worksheet => worksheet.sheet === row.sheet);
    if (!evidence) throw new Error('Missing correction evidence');
    row.corrected = { input: correctedRows.find(worksheet => worksheet.sheet === row.sheet).input,
      periodDays: evidence.periodDays, originalPeriodDays: evidence.originalPeriodDays,
      invoices: evidence.invoices, warnings: evidence.warnings,
      changes: audit.changes.filter(change => change.sheet === row.sheet) };
  }
  // Only export date hints; invoice text stays inside this local process.
  const directory = new URL('.private/verification/pdf-text/', root);
  const texts = readdirSync(directory).filter(name => /^\d+\.txt$/.test(name)).map(name => readFileSync(new URL(name, directory), 'utf8'));
  for (const row of rows) {
    const matches = texts.filter(text => text.includes('CURRENT CHARGES (Inclusive of GST)') &&
      text.includes(`CURRENT CHARGES (Inclusive of GST)${Number(row.input.bills.electricity.amount).toFixed(2)}`));
    const periods = [...new Set(matches.flatMap(text => [...text.matchAll(/(\d{1,2} [A-Za-z]{3} 20\d{2}) - (\d{1,2} [A-Za-z]{3} 20\d{2})/g)]
      .filter(match => match[1] !== match[2]).map(match => JSON.stringify({ start: new Date(`${match[1]} UTC`).toISOString().slice(0, 10), end: new Date(`${match[2]} UTC`).toISOString().slice(0, 10) }))))];
    if (periods.length === 1) row.electricityPeriod = JSON.parse(periods[0]);
  }
  if (named) {
    const labels = JSON.parse(readFileSync(new URL('.private/verification/workbook-labels.json', root), 'utf8'));
    if (labels.sha256 !== hash) staleSource();
    for (const row of rows) {
      const label = labels.sheets.find(sheet => sheet.sheet === row.sheet);
      if (!label) throw new Error('Missing labels');
      row.label = label.name;
      row.roster = [2, 3, 4, 5].map(number => ({ slot: `p${number}`, name: label.text[`A${number}`], room: label.text[`B${number === 3 ? 2 : number}`] }));
    }
  }
  return { rows, sourceHash: hash, reconciliation: { version: audit.version, duplicates: audit.duplicates, unmatched: audit.unmatched } };
}

export function loadPrivateHousehold() {
  const profile = JSON.parse(readFileSync(new URL('../../.private/verification/household-profile.json', import.meta.url), 'utf8'));
  const { rows, sourceHash } = loadPrivateWorkbook({ named: true });
  if (profile.version !== 1 || profile.sourceHash !== sourceHash) staleSource();
  return createWorkbookDataset({ rows, sourceHash, primaryOwnerName: profile.primaryOwnerName });
}

export function localWorkbookPlugin({ loadHousehold = loadPrivateHousehold } = {}) {
  return { name: 'local-private-workbook', apply: 'serve', configureServer(server) {
    server.middlewares.use((req, res, next) => {
      let path;
      try { path = decodeURIComponent(req.url || '').replaceAll('\\', '/'); }
      catch { res.statusCode = 400; res.end(); return; }
      if (/(?:^|\/)(?:\.private|\.wrangler|\.git|\.cline)(?:\/|$)|\.(?:xlsx|zip)(?:\?|$)|(?:^|\/)\.env/i.test(path)) {
        res.statusCode = 403; res.end('Private source access denied'); return;
      }
      next();
    });
    server.middlewares.use('/__local/workbook', (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (!allowLocalRequest(req)) { res.statusCode = 403; res.end('{"error":"Local verification only"}'); return; }
      try {
        res.end(JSON.stringify(loadPrivateWorkbook({ named: req.url?.includes('named=1') })));
      } catch { res.statusCode = 503; res.end('{"error":"Private extracts unavailable or stale. Refresh local verification extracts."}'); }
    });
    server.middlewares.use('/__local/household-history', (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (!allowLocalRequest(req)) { res.statusCode = 403; res.end('{"error":"Local verification only"}'); return; }
      try { res.end(JSON.stringify(loadHousehold())); }
      catch (cause) {
        res.statusCode = cause?.code === 'STALE_SOURCE' ? 409 : 503;
        res.end(JSON.stringify({ error: res.statusCode === 409
          ? 'Private household extracts or profile are stale. Refresh the local verification extracts and household profile, then retry.'
          : 'Private household extracts or profile are unavailable. Restore the local verification extracts and household profile, then retry.' }));
      }
    });
  } };
}
