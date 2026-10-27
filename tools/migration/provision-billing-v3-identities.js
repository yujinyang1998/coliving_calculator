import { createHash, randomUUID } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJSON, privateOutput, operatorToken, runExportProcess, BILLING_V3_TARGET, BILLING_V3_CAPTURE_SQL, assertBillingV3Target, queryBillingV3, decodeBillingV3Capture } from './billing-v3-operator.js';
import { encodeRecord, MODEL_CONTRACT, columnName } from '../../packages/billing-v3/storage-schema.js';

const hash = value => createHash('sha256').update(canonicalJSON(value)).digest('hex');
const quote = value => `'${String(value).replaceAll("'", "''")}'`;
const clone = value => JSON.parse(JSON.stringify(value));
function targetOnly(target) { if (target !== 'v3-staging') throw new Error('Identity provisioning is restricted to explicit v3-staging.'); }
function financialRows(capture) {
  const tables = clone(capture.tables); delete tables.loginIdentities; delete tables.commandHistory;
  for (const household of tables.household) delete household.revision;
  return tables;
}
export function prepareIdentityProvision(capture, input, target, preparedAt = new Date().toISOString()) {
  targetOnly(target); const state = decodeBillingV3Capture(capture);
  if (!Number.isFinite(Date.parse(preparedAt)) || typeof input?.projectId !== 'string' || !/^[a-z][a-z0-9-]{4,29}$/.test(input.projectId)
    || !Array.isArray(input.identities) || !input.identities.length || input.identities.length > 10) throw new Error('Provide a reviewed Firebase project and exact UID mappings.');
  if (state.household.writesPaused) throw new Error('Wait for maintenance to finish before provisioning.');
  const issuer = `https://securetoken.google.com/${input.projectId}`, seenUID = new Set(), seenEmail = new Set(), seenMember = new Set();
  const identities = input.identities.map(row => {
    if (Object.keys(row).some(key => !['email', 'subject', 'memberId'].includes(key)) || typeof row.subject !== 'string' || !row.subject || row.subject.length > 128 || /[\x00-\x20]/.test(row.subject)
      || typeof row.email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.email) || typeof row.memberId !== 'string') throw new Error('Every mapping requires a valid exact Firebase UID, email and existing member.');
    const email = row.email.trim().toLowerCase(), member = state.members.find(member => member.id === row.memberId && member.active && member.current);
    if (!member || seenUID.has(row.subject) || seenEmail.has(email) || seenMember.has(member.id)) throw new Error('Mappings must identify distinct existing active current members.');
    seenUID.add(row.subject); seenEmail.add(email); seenMember.add(member.id);
    const existing = state.loginIdentities.filter(identity => identity.provider === 'firebase' && identity.issuer === issuer && (identity.subject === row.subject || identity.email === email || identity.memberId === row.memberId));
    if (existing.some(identity => identity.subject !== row.subject || identity.email !== email || identity.memberId !== row.memberId || !identity.active) || existing.length > 1) throw new Error('An existing Firebase identity differs. Do not silently replace or re-link it.');
    return existing[0] || { id: `firebase-${hash([issuer, row.subject]).slice(0, 40)}`, provider: 'firebase', issuer, subject: row.subject, email, memberId: member.id, active: true };
  });
  const expectedRevision = state.household.revision, commandId = `provision-${hash({ household: state.household.id, expectedRevision, input: { projectId: input.projectId, identities } }).slice(0, 48)}`;
  const newIdentities = identities.filter(row => !state.loginIdentities.some(existing => existing.id === row.id));
  const receipt = { id: `command-${commandId}`, kind: 'identity-provision', commandId, actorId: state.household.primaryOwnerId, type: 'provisionFirebaseIdentities', revision: expectedRevision + 1,
    requestJson: { commandId, expectedRevision, projectId: input.projectId, identities: identities.map(({ memberId, email, subject }) => ({ memberId, email, subject })) },
    resultJson: { identityIds: identities.map(row => row.id), memberIds: identities.map(row => row.memberId) }, occurredAt: preparedAt,
    reason: 'Owner-authorized isolated staging Firebase identity provisioning; existing Access mappings and household financial records retained.' };
  return { format: 'coliving-billing-v3-identity-provision', version: 1, target: clone(BILLING_V3_TARGET), preparedAt, projectId: input.projectId,
    householdId: state.household.id, expectedRevision, commandId, input: clone(input), before: clone(capture), beforeChecksum: hash(capture), financialChecksum: hash(financialRows(capture)),
    identities, newIdentities, receipt };
}
export function validateIdentityProvision(plan) {
  if (plan?.format !== 'coliving-billing-v3-identity-provision' || plan.version !== 1 || canonicalJSON(plan.target) !== canonicalJSON(BILLING_V3_TARGET)) throw new Error('Unsupported or unpinned identity plan.');
  const expected = prepareIdentityProvision(plan.before, plan.input, 'v3-staging', plan.preparedAt);
  if (canonicalJSON(expected) !== canonicalJSON(plan)) throw new Error('Identity plan changed; prepare it again from a current capture.'); return plan;
}
function insert(collection, rows) {
  if (!rows.length) return [];
  const columns = ['household_id', 'ordinal', ...Object.keys(MODEL_CONTRACT[collection].fields).map(columnName)];
  const sql = `INSERT INTO ${MODEL_CONTRACT[collection].table} (${columns.join(',')}) SELECT ${columns.map(column => `json_extract(value,'$.${column}')`).join(',')} FROM json_each(${quote(JSON.stringify(rows))});`;
  if (Buffer.byteLength(sql) > 90000) throw new Error('Identity provisioning statement exceeds its reviewed size.'); return [sql];
}
export function identityProvisionStatements(plan) {
  validateIdentityProvision(plan);
  const row = plan.before.tables.household[0], household = quote(plan.householdId), participants = plan.identities.map(identity => quote(identity.memberId)).join(',');
  const maxOrdinal = name => Math.max(-1, ...plan.before.tables[name].map(row => row.ordinal));
  const originals = plan.before.tables.loginIdentities, identityFields = ['household_id', 'ordinal', ...Object.keys(MODEL_CONTRACT.loginIdentities.fields).map(columnName)];
  const originalGuard = `(SELECT COUNT(*) FROM bv3_login_identities WHERE household_id=${household})=${originals.length} AND NOT EXISTS(SELECT 1 FROM json_each(${quote(JSON.stringify(originals))}) expected WHERE NOT EXISTS(SELECT 1 FROM bv3_login_identities actual WHERE ${identityFields.map(field => `actual.${field} IS json_extract(expected.value,'$.${field}')`).join(' AND ')}))`;
  return [`SELECT CASE WHEN EXISTS(SELECT 1 FROM bv3_households WHERE id=${household} AND revision=${plan.expectedRevision} AND writes_paused=0 AND primary_owner_id=${quote(row.primary_owner_id)}) AND (SELECT COUNT(*) FROM bv3_members WHERE household_id=${household} AND id IN (${participants}) AND active=1 AND current=1)=${plan.identities.length} AND ${originalGuard} THEN 1 ELSE json('PROVISION_REVIEW_CHANGED') END AS checked;`,
    ...insert('loginIdentities', plan.newIdentities.map((identity, index) => encodeRecord('loginIdentities', identity, plan.householdId, maxOrdinal('loginIdentities') + 1 + index))),
    ...insert('commandHistory', [encodeRecord('commandHistory', plan.receipt, plan.householdId, maxOrdinal('commandHistory') + 1)]),
    `UPDATE bv3_households SET revision=${plan.expectedRevision + 1} WHERE id=${household};`];
}
export function verifyIdentityProvision(plan, capture, { allowLaterChanges = false } = {}) {
  validateIdentityProvision(plan); const state = decodeBillingV3Capture(capture);
  const receipt = state.commandHistory.find(row => row.commandId === plan.commandId);
  if (!receipt || canonicalJSON(receipt) !== canonicalJSON(plan.receipt)) throw new Error('Exact immutable identity-provisioning receipt was not found.');
  for (const identity of plan.identities) if (!state.loginIdentities.some(row => canonicalJSON(row) === canonicalJSON(identity))) throw new Error('Provisioned Firebase UID mapping differs.');
  for (const original of plan.before.tables.loginIdentities) if (!capture.tables.loginIdentities.some(row => canonicalJSON(row) === canonicalJSON(original))) throw new Error('An original identity mapping changed.');
  for (const original of plan.before.tables.commandHistory) if (!capture.tables.commandHistory.some(row => canonicalJSON(row) === canonicalJSON(original))) throw new Error('Original command history changed.');
  if (!allowLaterChanges && (state.household.revision !== plan.expectedRevision + 1 || hash(financialRows(capture)) !== plan.financialChecksum || state.loginIdentities.length !== plan.before.tables.loginIdentities.length + plan.newIdentities.length || state.commandHistory.length !== plan.before.tables.commandHistory.length + 1)) throw new Error('Unexpected household changes during identity provisioning. Investigate; never restore over saved work.');
  return { verified: true, revision: receipt.revision, currentRevision: state.household.revision, addedIdentities: plan.newIdentities.length, retainedIdentities: plan.before.tables.loginIdentities.length, financialUnchanged: !allowLaterChanges, commandId: plan.commandId };
}
async function captureRemote(target, token, query) { const rows = await query(target, token, BILLING_V3_CAPTURE_SQL); if (rows.length !== 1 || rows[0].results?.length !== 1) throw new Error('Incomplete identity verification response.'); return JSON.parse(rows[0].results[0].capture); }
export async function applyIdentityProvision({ plan, target, root = process.cwd(), env = process.env, readText = path => readFile(path, 'utf8'), run = runExportProcess, token = options => operatorToken(options), query = queryBillingV3,
  writePrivate = async (path, text) => { await mkdir(dirname(path), { recursive: true }); await writeFile(path, text, { flag: 'wx', mode: 0o600 }); } } = {}) {
  targetOnly(target); validateIdentityProvision(plan);
  const config = JSON.parse(await readText(resolve(root, BILLING_V3_TARGET.config))), pinned = assertBillingV3Target(target, config, env);
  if (config.vars?.FIREBASE_PROJECT_ID !== plan.projectId || config.vars?.AUTH_PROVIDER !== 'firebase' || config.vars?.BILLING_MODEL !== 'v3') throw new Error('Identity issuer must match this staging deployment.');
  const bearer = await token({ root, env, run }), before = await captureRemote(pinned, bearer, query);
  if (before.tables.commandHistory.some(row => row.command_id === plan.commandId)) return { ...verifyIdentityProvision(plan, before, { allowLaterChanges: true }), replayed: true };
  if (hash(before) !== plan.beforeChecksum) throw new Error('Household changed since review. Prepare a new identity plan; no mapping was written.');
  const prefix = privateOutput(`.private/current-v3/identity-operations/${randomUUID()}`, root), sqlPath = `${prefix}.sql`, configPath = `${prefix}.config.json`;
  await writePrivate(configPath, JSON.stringify({ name: pinned.worker, account_id: pinned.accountId, compatibility_date: '2026-10-12', d1_databases: [{ binding: 'DB', database_id: pinned.databaseId, database_name: pinned.databaseName }] }));
  await writePrivate(sqlPath, ['-- PRIVATE: owner-authorized identity mapping only, pinned isolated staging.', ...identityProvisionStatements(plan), ''].join('\n'));
  let lostResponse = false;
  try { await run({ command: process.execPath, args: [resolve(root, 'node_modules/wrangler/bin/wrangler.js'), 'd1', 'execute', 'DB', '--remote', '--config', configPath, '--file', sqlPath, '--yes'], cwd: root, env }); }
  catch { lostResponse = true; }
  const captured = await captureRemote(pinned, bearer, query), evidence = verifyIdentityProvision(plan, captured);
  await writePrivate(`${prefix}.capture.json`, JSON.stringify(captured)); await writePrivate(`${prefix}.evidence.json`, JSON.stringify({ ...evidence, checkedAt: new Date().toISOString(), recoveredResponse: lostResponse }, null, 2));
  return { ...evidence, recoveredResponse: lostResponse };
}
const usage = `Pinned staging Firebase UID provisioning; no user creation or financial changes:
  node tools/migration/provision-billing-v3-identities.js prepare v3-staging <private-capture.json> <private-identity-input.json> <new-.private-plan.json>
  node tools/migration/provision-billing-v3-identities.js apply v3-staging <private-plan.json>
  node tools/migration/provision-billing-v3-identities.js check v3-staging <private-plan.json> <private-capture.json>`;
export async function runIdentityProvisionCLI(args) {
  const [command, target, ...paths] = args; targetOnly(target);
  if (command === 'prepare' && paths.length === 3) {
    const plan = prepareIdentityProvision(JSON.parse(await readFile(resolve(paths[0]), 'utf8')), JSON.parse(await readFile(resolve(paths[1]), 'utf8')), target), path = privateOutput(paths[2]);
    await mkdir(dirname(path), { recursive: true }); await writeFile(path, JSON.stringify(plan, null, 2), { flag: 'wx', mode: 0o600 });
    return { prepared: true, expectedRevision: plan.expectedRevision, addedIdentities: plan.newIdentities.length, commandId: plan.commandId, financialChecksum: plan.financialChecksum };
  }
  if (command === 'apply' && paths.length === 1) return applyIdentityProvision({ plan: JSON.parse(await readFile(resolve(paths[0]), 'utf8')), target });
  if (command === 'check' && paths.length === 2) return verifyIdentityProvision(JSON.parse(await readFile(resolve(paths[0]), 'utf8')), JSON.parse(await readFile(resolve(paths[1]), 'utf8')));
  throw new Error(usage);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(await runIdentityProvisionCLI(process.argv.slice(2)), null, 2)); }
  catch (error) { console.error(error.code === 'EEXIST' ? 'Private output already exists; preserve it and choose a new path.' : error instanceof SyntaxError ? 'Private input or configuration is not valid JSON.' : error.message); process.exitCode = 1; }
}
