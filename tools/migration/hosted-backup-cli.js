import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, dirname, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHostedBackup, hostedBackupSummary, prepareStagingRestore, stagingRestoreSQL, verifyStagingCopy } from './hosted-backup.js';

const usage = `Local files only; no remote reads or writes:
  node tools/migration/hosted-backup-cli.js capture <private-D1-capture.json> <.private/backup.json>
  node tools/migration/hosted-backup-cli.js verify <hosted-backup.json>
  node tools/migration/hosted-backup-cli.js prepare-staging <hosted-backup.json> <private-mapping.json> <staging-target.json> <.private/output-prefix>
  node tools/migration/hosted-backup-cli.js verify-staging <hosted-backup.json> <private-staging-capture.json> <staging-target.json>`;

export function privateOutput(path, root = process.cwd()) {
  const base = resolve(root, '.private'), output = resolve(root, path), child = relative(base, output);
  if (!child || child.startsWith('..') || isAbsolute(child)) throw new Error('Hosted backups and prepared imports must be written inside .private/.');
  return output;
}
const readJSON = async path => JSON.parse(await readFile(resolve(path), 'utf8'));
async function writePrivate(path, text) {
  const output = privateOutput(path);
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, text, { flag: 'wx', mode: 0o600 });
}

export async function runHostedBackupCLI(args, log = console.log) {
  const [command, ...paths] = args;
  if (command === 'capture' && paths.length === 2) {
    const backup = createHostedBackup(await readJSON(paths[0]));
    await writePrivate(paths[1], JSON.stringify(backup, null, 2) + '\n');
    log(JSON.stringify(hostedBackupSummary(backup), null, 2));
  } else if (command === 'verify' && paths.length === 1) {
    log(JSON.stringify(hostedBackupSummary(await readJSON(paths[0])), null, 2));
  } else if (command === 'prepare-staging' && paths.length === 4) {
    const backup = await readJSON(paths[0]), mapping = await readJSON(paths[1]), target = await readJSON(paths[2]);
    const plan = prepareStagingRestore(backup, mapping, { target }), sql = stagingRestoreSQL(plan), prefix = privateOutput(paths[3]);
    await writePrivate(prefix + '.prepared.json', JSON.stringify(plan, null, 2) + '\n');
    await writePrivate(prefix + '.sql', sql);
    log(JSON.stringify({ prepared: true, target: plan.target, migrationId: plan.migrationId, sourceChecksum: plan.sourceChecksum,
      revision: plan.state.revision, stateChecksum: plan.evidence.checksum, mappedAccounts: plan.identities.length }, null, 2));
    log('Prepared locally. Original hosted identity mappings remain in the private backup; staging gets the explicit test mapping only.');
  } else if (command === 'verify-staging' && paths.length === 3) {
    const result = verifyStagingCopy(await readJSON(paths[0]), await readJSON(paths[1]), await readJSON(paths[2]));
    const { ledgerTotals, ...evidence } = result.evidence;
    log(JSON.stringify({ ...result, evidence }, null, 2));
  } else throw new Error(usage);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await runHostedBackupCLI(process.argv.slice(2)); } catch (error) {
    console.error(error instanceof SyntaxError ? 'An input file is not valid JSON.'
      : error.code === 'ENOENT' ? 'An input file was not found.'
        : error.code === 'EEXIST' ? 'Output already exists; preserve it and choose a new private output name.' : error.message);
    process.exitCode = 1;
  }
}
