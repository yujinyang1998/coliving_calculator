import { spawn } from 'node:child_process';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateStagingConfig, verifyProtection } from '../deploy.js';
import { privateOutput } from './hosted-backup-cli.js';
import { stagingRestoreSQL, validateStagingTarget } from './hosted-backup.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const writePrivateFile = async (path, text) => {
  await mkdir(dirname(path), { recursive: true }); await writeFile(path, text, { flag: 'wx', mode: 0o600 });
};
// Wrangler errors can contain SQL excerpts. Keep subprocess output private and
// report only success/failure; the original inputs are retained for investigation.
export function runPrivateProcess({ command, args, cwd, env }) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'ignore', 'ignore'], shell: false, windowsHide: true });
    child.once('error', () => reject(new Error('Staging import could not start. Check local Wrangler installation and authorization.')));
    child.once('close', code => code === 0 ? resolveRun() : reject(new Error('Staging import failed. Read the staging database before retrying; do not replace existing data. Private SQL output was suppressed.')));
  });
}

export async function restoreStaging(plan, { rootPath = root, env = process.env, fetchImpl = fetch,
  readText = path => readFile(path, 'utf8'), fileExists = existsSync, run = runPrivateProcess,
  writeSQL = writePrivateFile, writeConfig = writePrivateFile } = {}) {
  // Validate everything before touching a target or writing a SQL file.
  const sql = stagingRestoreSQL(plan);
  const production = JSON.parse(await readText(resolve(rootPath, 'wrangler.jsonc')));
  const staging = JSON.parse(await readText(resolve(rootPath, 'wrangler.staging.jsonc')));
  const selected = validateStagingConfig(staging, production, env);
  const target = { environment: 'staging', accountId: selected.account, databaseId: selected.databaseId,
    databaseName: selected.database, worker: selected.worker, origin: selected.origin };
  validateStagingTarget(target, plan.sourceBackup.source);
  for (const key of Object.keys(target)) if (target[key] !== plan.target[key]) throw new Error('Prepared restore targets a different staging resource; no import was attempted.');
  if (plan.identities.some(row => row.issuer !== selected.issuer)) throw new Error('Staging identity issuer does not match the protected deployment.');
  const wrangler = resolve(rootPath, 'node_modules/wrangler/bin/wrangler.js');
  if (!fileExists(wrangler)) throw new Error('Install root dependencies with npm ci before importing staging.');
  await verifyProtection({ origin: target.origin, issuer: selected.issuer, fetchImpl });
  const prefix = privateOutput(`.private/staging-import/${plan.migrationId}-${randomUUID()}`, rootPath);
  const sqlPath = prefix + '.sql', configPath = prefix + '.target.jsonc';
  // Freeze only the reviewed account/resource binding. Passing the original
  // config path after network probes would allow concurrent edits to change
  // the selected database between validation and Wrangler execution.
  await writeConfig(configPath, JSON.stringify({ name: target.worker, account_id: target.accountId,
    d1_databases: [{ binding: 'DB', database_name: target.databaseName, database_id: target.databaseId }] }, null, 2) + '\n');
  await writeSQL(sqlPath, sql);
  await run({ command: process.execPath, args: [wrangler, 'd1', 'execute', 'DB', '--remote', '--config',
    configPath, '--file', sqlPath, '--yes'], cwd: rootPath, env });
  return { importedOrRetried: true, target, migrationId: plan.migrationId, expectedRevision: plan.state.revision,
    expectedStateChecksum: plan.evidence.checksum, notice: 'Read staging and run verify-staging to prove exact state equality before testing.' };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3) throw new Error('Usage: node tools/migration/restore-staging.js <.private/hosted.prepared.json>');
    const path = privateOutput(process.argv[2], root);
    const plan = JSON.parse(await readFile(path, 'utf8'));
    console.log(JSON.stringify(await restoreStaging(plan), null, 2));
  } catch (error) {
    console.error(error instanceof SyntaxError ? 'A private plan or configuration is not valid JSON.'
      : error.code === 'ENOENT' ? 'A private plan or configuration was not found.' : error.message);
    process.exitCode = 1;
  }
}
