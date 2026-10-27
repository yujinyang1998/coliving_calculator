import { createHash, randomUUID } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJSON, privateOutput, operatorToken, runExportProcess, BILLING_V3_TARGET, BILLING_V3_CAPTURE_SQL, assertBillingV3Target, queryBillingV3, decodeBillingV3Capture } from './billing-v3-operator.js';
import { MODEL_CONTRACT, COLLECTIONS, columnName, encodeRecord } from '../../packages/billing-v3/storage-schema.js';

const copy = value => JSON.parse(JSON.stringify(value));
const same = (left, right) => canonicalJSON(left) === canonicalJSON(right);
const hash = value => createHash('sha256').update(canonicalJSON(value)).digest('hex');
const quote = value => `'${String(value).replaceAll("'", "''")}'`;
const names = Object.keys(MODEL_CONTRACT);
const comparePeriods = (a, b) => (a.start || a.month || '').localeCompare(b.start || b.month || '') || (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id);
const columns = name => [...(name === 'household' ? [] : ['household_id', 'ordinal']), ...Object.keys(MODEL_CONTRACT[name].fields).map(columnName)];
function targetOnly(target) { if (target !== 'v3-staging') throw new Error('Test copies are restricted to explicit v3-staging; original staging and production are forbidden.'); }
function evidence(original, marker) { return { ...copy(original || {}), testOnly: copy(marker) }; }

/** A separate, review-required copy. Original evidence is retained unchanged;
 * no original count, payment, identity, permission or snapshot is modified. */
export function prepareImportedTestCopy(capture, input, target, preparedAt = new Date().toISOString()) {
  targetOnly(target);
  if (!input || Object.keys(input).some(key => !['runId', 'sourcePeriodId'].includes(key)) || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(input.runId || '') || !Number.isFinite(Date.parse(preparedAt))) throw new Error('Provide a short stable test run ID and valid preparation time.');
  const baseline = decodeBillingV3Capture(capture), household = baseline.household;
  if (household.writesPaused || !Number.isSafeInteger(household.revision + 1)) throw new Error('The test household must be writable at a valid revision.');
  const owner = baseline.members.find(row => row.id === household.primaryOwnerId && row.active && row.role === 'owner');
  if (!owner) throw new Error('An existing active primary owner must attribute the test copy.');
  const source = [...baseline.billingPeriods].filter(row => row.sourceEvidence?.baseline && !row.sourceEvidence?.testOnly).sort(comparePeriods)[0];
  if (!source || input.sourcePeriodId && input.sourcePeriodId !== source.id) throw new Error('Only the earliest original imported period can be copied.');
  const sourceInvoices = baseline.invoices.filter(row => row.periodId === source.id), sourceBills = baseline.bills.filter(row => row.periodId === source.id);
  const counts = baseline.attendance.filter(row => row.periodId === source.id);
  if (!sourceInvoices.length || sourceInvoices.some(row => row.kind !== 'imported') || !sourceBills.length || sourceBills.some(row => row.sourceKind !== 'workbook' || !sourceInvoices.some(invoice => invoice.id === row.invoiceId))
    || !counts.length || counts.some(row => row.mode !== 'count' || row.sourceBillId || !Number.isSafeInteger(row.days) || row.days < 0)
    || source.sourceEvidence.baseline.roster.some(person => !counts.some(row => row.memberId === person.id))) throw new Error('Source must contain a complete imported invoice, category and recorded-count model.');
  const prefix = `staging-copy-${hash([household.id, input.runId]).slice(0, 32)}`;
  const id = (kind, original) => `${prefix}-${kind}-${hash(original).slice(0, 24)}`;
  const periodId = id('period', source.id), invoiceMap = new Map(sourceInvoices.map(row => [row.id, id('invoice', row.id)])), billMap = new Map(sourceBills.map(row => [row.id, id('bill', row.id)]));
  const marker = { runId: input.runId, sourcePeriodId: source.id, label: 'STAGING TEST COPY', sourceBaselineSha256: hash(source.sourceEvidence.baseline) };
  const newPeriod = { ...copy(source), id: periodId, label: `STAGING TEST COPY ${input.runId} · ${source.label || source.month}`, order: Math.min(source.order, ...baseline.billingPeriods.filter(row => row.start === source.start).map(row => row.order)) - 1,
    status: 'historical-review', checklist: (source.checklist || []).map(row => ({ ...copy(row), ...(row.billIds ? { billIds: row.billIds.map(billId => { if (!billMap.has(billId)) throw new Error('Source checklist has an unrelated bill.'); return billMap.get(billId); }) } : {}) })), sourceEvidence: evidence(source.sourceEvidence, marker) };
  if (!Number.isSafeInteger(newPeriod.order) || baseline.billingPeriods.some(row => row.status !== 'published' && comparePeriods(row, newPeriod) < 0)) throw new Error('An earlier unresolved period would enter the test settlement. Do not reorder or modify original periods.');
  const additions = Object.fromEntries(COLLECTIONS.map(name => [name, []]));
  additions.billingPeriods = [newPeriod];
  additions.invoices = sourceInvoices.map(row => {
    const value = { ...copy(row), id: invoiceMap.get(row.id), periodId, reviewed: false, roomSplits: {}, sourceEvidence: evidence(row.sourceEvidence, { ...marker, sourceInvoiceId: row.id }) };
    delete value.reviewedFingerprint; delete value.entryPresetId; return value;
  });
  additions.bills = sourceBills.map(row => {
    const value = { ...copy(row), id: billMap.get(row.id), periodId, invoiceId: invoiceMap.get(row.invoiceId), status: 'draft', sourceEvidence: evidence(row.sourceEvidence, { ...marker, sourceBillId: row.id }) };
    delete value.snapshot; delete value.entryPresetRowId; return value;
  });
  additions.attendance = counts.map(row => {
    const value = { ...copy(row), id: id('count', row.id), periodId, status: 'review', sourceEvidence: evidence(row.sourceEvidence, { ...marker, sourceAttendanceId: row.id }) };
    delete value.confirmedBy; delete value.changedBy; delete value.revision; return value;
  });
  const manifest = { runId: input.runId, householdId: household.id, sourcePeriodId: source.id, periodId, invoiceIds: additions.invoices.map(row => row.id), billIds: additions.bills.map(row => row.id), attendanceIds: additions.attendance.map(row => row.id),
    baselineSha256: hash(baseline), seededRevision: household.revision + 1, sourceBaselineSha256: marker.sourceBaselineSha256 };
  const commandId = `${prefix}-seed`, receipt = { id: `${prefix}-receipt`, kind: 'staging-test-copy', commandId, actorId: owner.id, type: 'seedImportedTestCopy', revision: manifest.seededRevision,
    requestJson: { runId: input.runId, expectedRevision: household.revision, sourcePeriodId: source.id, baselineSha256: manifest.baselineSha256 }, resultJson: manifest, occurredAt: preparedAt,
    reason: 'Owner-authorized isolated STAGING TEST COPY for imported workflow verification. Original records retained; copied counts and provider controls require review. No actual cash history asserted.' };
  additions.commandHistory = [receipt];
  const originalIds = new Set(COLLECTIONS.flatMap(name => baseline[name].map(row => row.id)));
  for (const row of Object.values(additions).flat()) if (originalIds.has(row.id)) throw new Error('This test run already exists or its stable identity collides; reuse its original plan.');
  const expectedCapture = copy(capture), addedRows = {};
  for (const name of COLLECTIONS) {
    const ordinal = Math.max(-1, ...capture.tables[name].map(row => row.ordinal)) + 1;
    addedRows[name] = additions[name].map((row, index) => encodeRecord(name, row, household.id, ordinal + index)); expectedCapture.tables[name].push(...addedRows[name]);
  }
  expectedCapture.tables.household[0].revision = manifest.seededRevision;
  const seedModel = decodeBillingV3Capture(expectedCapture);
  return { format: 'coliving-billing-v3-imported-test-copy', version: 1, target: copy(BILLING_V3_TARGET), preparedAt, input: copy(input), manifest, commandId, receipt,
    before: copy(capture), beforeChecksum: hash(capture), baseline, seedModel, addedRows, expectedCapture, seededChecksum: hash(seedModel), seededRowsChecksum: hash(expectedCapture) };
}

export function validateImportedTestPlan(plan) {
  if (plan?.format !== 'coliving-billing-v3-imported-test-copy' || plan.version !== 1 || !same(plan.target, BILLING_V3_TARGET)) throw new Error('Unsupported or unpinned staging test-copy plan.');
  if (!same(prepareImportedTestCopy(plan.before, plan.input, 'v3-staging', plan.preparedAt), plan)) throw new Error('Test-copy plan changed; prepare it again from the current captured model.');
  return plan;
}

export function verifyImportedTestCopy(plan, modelOrCapture, { allowLaterChanges = false } = {}) {
  validateImportedTestPlan(plan);
  const model = modelOrCapture?.format === 'coliving-billing-v3-capture' ? decodeBillingV3Capture(modelOrCapture) : modelOrCapture;
  if (!model || model.modelVersion !== 3 || model.household?.id !== plan.manifest.householdId) throw new Error('Wrong test-copy household or model.');
  const beforeHeader = copy(plan.baseline.household), afterHeader = copy(model.household); delete beforeHeader.revision; delete afterHeader.revision;
  if (!same(beforeHeader, afterHeader)) throw new Error('Original household settings changed; investigate without restoring over saved work.');
  for (const name of COLLECTIONS) {
    if (!Array.isArray(model[name])) throw new Error('Incomplete test-copy model.');
    const current = new Map(model[name].map(row => [row.id, row]));
    if (plan.baseline[name].some(row => !same(row, current.get(row.id)))) throw new Error('An original record changed; investigate without restoring over saved work.');
  }
  const receipt = model.commandHistory.find(row => row.commandId === plan.commandId), period = model.billingPeriods.find(row => row.id === plan.manifest.periodId);
  if (!same(receipt, plan.receipt) || !period || !same(period.sourceEvidence, plan.seedModel.billingPeriods.find(row => row.id === period.id).sourceEvidence)
    || ['invoices', 'bills', 'attendance'].some(name => plan.addedRows[name].some(row => !model[name].some(current => current.id === row.id))) || model.household.revision < plan.manifest.seededRevision) throw new Error('The exact attributed test copy was not found.');
  if (!allowLaterChanges && (hash(model) !== plan.seededChecksum || modelOrCapture?.format === 'coliving-billing-v3-capture' && hash(modelOrCapture) !== plan.seededRowsChecksum)) throw new Error('Test copy differs from its exact fresh seed; do not rerun a financial journey blindly.');
  return { verified: true, exactSeed: !allowLaterChanges, originalRecordsPreserved: true, revision: model.household.revision, seededRevision: plan.manifest.seededRevision, commandId: plan.commandId, baselineSha256: plan.manifest.baselineSha256 };
}

function chunks(rows, render, maxRows = Infinity) {
  const result = []; let chunk = [];
  for (const row of rows) {
    if (chunk.length === maxRows || Buffer.byteLength(render([...chunk, row])) > 90000) {
      if (!chunk.length) throw new Error('One test-copy record exceeds the reviewed SQL limit.'); result.push(render(chunk)); chunk = [];
    }
    chunk.push(row); if (Buffer.byteLength(render(chunk)) > 90000) throw new Error('One test-copy record exceeds the reviewed SQL limit.');
  }
  if (chunk.length) result.push(render(chunk)); return result;
}
function largeRowGuards(name, row) {
  const table = MODEL_CONTRACT[name].table, remaining = { ...row }, large = [];
  const literal = value => value === null ? 'NULL' : typeof value === 'number' ? String(value) : quote(value);
  const failure = "ELSE json('TEST_COPY_BASELINE_CHANGED') END AS checked;";
  const header = () => `SELECT CASE WHEN EXISTS(SELECT 1 FROM ${table} actual WHERE ${[
    ...Object.entries(remaining).map(([field, value]) => `actual.${field} IS ${literal(value)}`),
    ...large.map(([field, value]) => `length(CAST(actual.${field} AS BLOB))=${Buffer.byteLength(value)}`),
  ].join(' AND ')}) THEN 1 ${failure}`;
  while (Buffer.byteLength(header()) > 90000) {
    const candidate = Object.entries(remaining).filter(([field, value]) => !['id', 'household_id'].includes(field) && typeof value === 'string').sort((a, b) => Buffer.byteLength(b[1]) - Buffer.byteLength(a[1]))[0];
    if (!candidate) throw new Error('A test-copy baseline row cannot be checked within the reviewed SQL limit.');
    large.push(candidate); delete remaining[candidate[0]];
  }
  const result = [header()], key = `${name === 'household' ? '' : `household_id=${quote(row.household_id)} AND `}id=${quote(row.id)}`;
  for (const [field, value] of large) {
    let text = '', escapedBytes = 0, offset = 1;
    const flush = () => {
      if (!text) return;
      const bytes = Buffer.byteLength(text);
      const sql = `SELECT CASE WHEN EXISTS(SELECT 1 FROM ${table} WHERE ${key} AND substr(CAST(${field} AS BLOB),${offset},${bytes}) IS CAST(${quote(text)} AS BLOB)) THEN 1 ${failure}`;
      if (Buffer.byteLength(sql) > 90000) throw new Error('A test-copy field segment exceeds the reviewed SQL limit.');
      result.push(sql); offset += bytes; text = ''; escapedBytes = 0;
    };
    // Split on Unicode code points but compare UTF-8 bytes. This also preserves
    // supplementary characters and distinguishes equal-looking JSON strings.
    for (const character of value) {
      if (character === '\0') throw new Error('A baseline field contains a literal NUL; use a separately reviewed binary import strategy.');
      const bytes = Buffer.byteLength(character) + (character === "'" ? 1 : 0);
      if (escapedBytes + bytes > 78000) flush();
      text += character; escapedBytes += bytes;
    }
    flush();
  }
  return result;
}
function baselineGuards(name, rows) {
  const table = MODEL_CONTRACT[name].table;
  const render = values => `SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM json_each(${quote(JSON.stringify(values))}) expected WHERE NOT EXISTS(SELECT 1 FROM ${table} actual WHERE ${columns(name).map(field => `actual.${field} IS json_extract(expected.value,'$.${field}')`).join(' AND ')})) THEN 1 ELSE json('TEST_COPY_BASELINE_CHANGED') END AS checked;`;
  const result = []; let chunk = [];
  for (const row of rows) {
    if (Buffer.byteLength(render([...chunk, row])) <= 90000) { chunk.push(row); continue; }
    if (chunk.length) { result.push(render(chunk)); chunk = []; }
    if (Buffer.byteLength(render([row])) <= 90000) chunk = [row];
    else result.push(...largeRowGuards(name, row));
  }
  if (chunk.length) result.push(render(chunk)); return result;
}
/** Execute this complete array in ONE atomic D1 batch or Wrangler import. */
export function importedTestCopyStatements(plan) {
  validateImportedTestPlan(plan);
  const statements = [], guards = [], household = quote(plan.manifest.householdId);
  // Counts plus exact row comparisons cover changes which improperly failed to
  // advance revision as well as ordinary concurrent revision-checked saves.
  guards.push(`SELECT CASE WHEN ${names.map(name => `(SELECT COUNT(*) FROM ${MODEL_CONTRACT[name].table})=${plan.before.tables[name].length}`).join(' AND ')} THEN 1 ELSE json('TEST_COPY_BASELINE_CHANGED') END AS checked;`);
  for (const name of names) guards.push(...baselineGuards(name, plan.before.tables[name]));
  // Retain every SELECT and its failure expression. UNION ALL emits every guard
  // row; do not wrap this in EXISTS/LIMIT, which could skip later comparisons.
  // workerd restricts compound SELECT to five terms (stricter than Node SQLite).
  statements.push(...chunks(guards, values => `${values.map(sql => sql.slice(0, -1)).join('\nUNION ALL\n')};`, 5));
  for (const name of ['billingPeriods', 'invoices', 'bills', 'attendance', 'commandHistory']) statements.push(...chunks(plan.addedRows[name], values => {
    const fields = columns(name); return `INSERT INTO ${MODEL_CONTRACT[name].table} (${fields.join(',')}) SELECT ${fields.map(field => `json_extract(value,'$.${field}')`).join(',')} FROM json_each(${quote(JSON.stringify(values))});`;
  }));
  statements.push(`UPDATE bv3_households SET revision=${plan.manifest.seededRevision} WHERE id=${household} AND revision=${plan.baseline.household.revision} AND writes_paused=0;`);
  if (statements.length > 40) throw new Error('Test-copy operation exceeds the reviewed 40-statement atomic budget; do not split it.');
  return statements;
}

async function remoteCapture(target, bearer, query) { const rows = await query(target, bearer, BILLING_V3_CAPTURE_SQL); if (rows.length !== 1 || rows[0].results?.length !== 1) throw new Error('Incomplete test-copy verification response.'); return JSON.parse(rows[0].results[0].capture); }
export async function applyImportedTestCopy({ plan, target, root = process.cwd(), env = process.env, readText = path => readFile(path, 'utf8'), run = runExportProcess, token = options => operatorToken(options), query = queryBillingV3,
  writePrivate = async (path, text) => { await mkdir(dirname(path), { recursive: true }); await writeFile(path, text, { flag: 'wx', mode: 0o600 }); } } = {}) {
  targetOnly(target); validateImportedTestPlan(plan);
  const config = JSON.parse(await readText(resolve(root, BILLING_V3_TARGET.config))), pinned = assertBillingV3Target(target, config, env);
  if (config.vars?.BILLING_MODEL !== 'v3' || config.vars?.AUTH_PROVIDER !== 'firebase' || config.vars?.FIREBASE_PROJECT_ID !== 'coliving-auth-staging') throw new Error('Only the isolated Firebase v3 staging deployment may receive a test copy.');
  const statements = importedTestCopyStatements(plan), bearer = await token({ root, env, run }), before = await remoteCapture(pinned, bearer, query);
  if (before.tables.commandHistory.some(row => row.command_id === plan.commandId)) return { ...verifyImportedTestCopy(plan, before, { allowLaterChanges: true }), replayed: true };
  if (hash(before) !== plan.beforeChecksum) throw new Error('Household changed since preparation; no test copy was written. Prepare a new reviewed plan.');
  const prefix = privateOutput(`.private/current-v3/test-copy-operations/${randomUUID()}`, root), sqlPath = `${prefix}.sql`, configPath = `${prefix}.config.json`;
  await writePrivate(configPath, JSON.stringify({ name: pinned.worker, account_id: pinned.accountId, compatibility_date: '2026-10-12', d1_databases: [{ binding: 'DB', database_id: pinned.databaseId, database_name: pinned.databaseName }] }));
  await writePrivate(sqlPath, ['-- PRIVATE: execute the complete operation atomically. Isolated staging test copy only; originals are retained.', ...statements, ''].join('\n'));
  let recoveredResponse = false;
  try { await run({ command: process.execPath, args: [resolve(root, 'node_modules/wrangler/bin/wrangler.js'), 'd1', 'execute', 'DB', '--remote', '--config', configPath, '--file', sqlPath, '--yes'], cwd: root, env }); } catch { recoveredResponse = true; }
  const capture = await remoteCapture(pinned, bearer, query), evidence = verifyImportedTestCopy(plan, capture);
  await writePrivate(`${prefix}.capture.json`, JSON.stringify(capture)); await writePrivate(`${prefix}.evidence.json`, JSON.stringify({ ...evidence, recoveredResponse, checkedAt: new Date().toISOString() }, null, 2));
  return { ...evidence, recoveredResponse };
}

const usage = `Isolated imported test copy; no public seeding endpoint and no production target:
  node tools/migration/billing-v3-test-copy.js prepare v3-staging <private-capture.json> <run-id> <new-.private-plan.json>
  node tools/migration/billing-v3-test-copy.js apply v3-staging <private-plan.json>
  node tools/migration/billing-v3-test-copy.js check v3-staging <private-plan.json> <private-capture-or-model.json>`;
export async function runImportedTestCopyCLI(args) {
  const [command, target, ...paths] = args; targetOnly(target);
  if (command === 'prepare' && paths.length === 3) {
    const plan = prepareImportedTestCopy(JSON.parse(await readFile(resolve(paths[0]), 'utf8')), { runId: paths[1] }, target), output = privateOutput(paths[2]);
    const statements = importedTestCopyStatements(plan); await mkdir(dirname(output), { recursive: true }); await writeFile(output, JSON.stringify(plan, null, 2), { flag: 'wx', mode: 0o600 });
    return { prepared: true, expectedRevision: plan.baseline.household.revision, seededRevision: plan.manifest.seededRevision, baselineSha256: plan.manifest.baselineSha256, statementCount: statements.length, addedInvoices: plan.manifest.invoiceIds.length, addedBills: plan.manifest.billIds.length };
  }
  if (command === 'apply' && paths.length === 1) return applyImportedTestCopy({ plan: JSON.parse(await readFile(resolve(paths[0]), 'utf8')), target });
  if (command === 'check' && paths.length === 2) return verifyImportedTestCopy(JSON.parse(await readFile(resolve(paths[0]), 'utf8')), JSON.parse(await readFile(resolve(paths[1]), 'utf8')));
  throw new Error(usage);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(await runImportedTestCopyCLI(process.argv.slice(2)), null, 2)); }
  catch (error) { console.error(error.code === 'EEXIST' ? 'Private output already exists; choose a new path.' : error instanceof SyntaxError ? 'Private input or configuration is not valid JSON.' : error.message); process.exitCode = 1; }
}
