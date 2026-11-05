import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { privateEvidencePath } from './capture-cloud-cpu.js';
import { runCpuReport } from './cloud-cpu.js';
import { runDevelopmentCapacity } from './development-capacity.js';
import { runFreePlatformCapacity } from './free-platform-capacity.js';
import { digest, saveNew } from './release-runner.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const usage = 'npm run verify:capacity -- [--plan .private/verification/capacity-plan.json]. Offline assessment of existing native/cohort/account/platform evidence; does not collect traffic or change a plan.';
export function parseCapacityArguments(args) {
  if (args.length === 1 && args[0] === '--help') return { help: true };
  if (!args.length) return { plan: '.private/verification/capacity-plan.json' };
  if (args.length === 2 && args[0] === '--plan' && !args[1].startsWith('--')) return { plan: args[1] };
  throw Error(usage);
}

export function runCapacity({ plan: planPath }, { root = ROOT, log = console.log,
  cpu = runCpuReport, development = runDevelopmentCapacity, platform = runFreePlatformCapacity } = {}) {
  const file = privateEvidencePath(root, planPath), planText = readFileSync(file, 'utf8'), plan = JSON.parse(planText);
  const keys = ['cpu', 'cohorts', 'accountUsage', 'fixedScripts', 'platformUsage'];
  if (plan?.formatVersion !== 1 || Object.keys(plan).some(key => key !== 'formatVersion' && !keys.includes(key))
    || keys.some(key => typeof plan[key] !== 'string')) throw Error('Use the private capacity plan described in docs/RELEASE_VERIFICATION.md.');
  const paths = Object.fromEntries(keys.map(key => [key, privateEvidencePath(root, plan[key])]));
  // Validate/read every input before starting any assessment or reserving output.
  const inputs = Object.fromEntries(keys.map(key => [key, { path: relative(root, paths[key]), sha256: digest(readFileSync(paths[key])) }]));
  const directory = dirname(privateEvidencePath(root, `.private/verification/capacity/${randomUUID()}/summary.json`));
  const native = cpu({ path: paths.cpu, log() {} }); saveNew(join(directory, 'native-report.json'), native.report);
  const measured = development([paths.cpu, paths.cohorts, paths.accountUsage, paths.fixedScripts], { log() {} });
  const measuredPath = join(directory, 'development-report.json'); saveNew(measuredPath, measured.report);
  const limits = platform([paths.cpu, measuredPath, paths.platformUsage], { log() {} }); saveNew(join(directory, 'platform-report.json'), limits.report);
  const reports = { native: native.report, development: measured.report, platform: limits.report };
  if (digest(readFileSync(file)) !== digest(planText) || keys.some(key => digest(readFileSync(paths[key])) !== inputs[key].sha256)) throw Error('Capacity evidence changed during assessment. Keep these reports and start a new assessment.');
  const statuses = Object.values(reports).map(report => report.status);
  const results = [native, measured, limits];
  const status = statuses.some(value => ['failed', 'target-missed'].includes(value)) || results.some(value => ![0, 2].includes(value.exitCode)) ? 'failed'
    : statuses.every(value => value === 'passed') && results.every(value => value.exitCode === 0) ? 'passed' : 'pending';
  const report = { formatVersion: 1, status, checkedAt: new Date().toISOString(), planSha256: digest(planText), inputs,
    reports: Object.fromEntries(Object.entries(reports).map(([key, value]) => [key, value.status])),
    scope: 'Offline development Free-capacity qualification. Original thresholds, freshness, cohort windows and missing evidence rules remain in force. No traffic collection or billing change.' };
  saveNew(join(directory, 'summary.json'), report);
  log(`Free capacity ${status}. Reports: ${relative(root, directory)}.`);
  return { report, exitCode: status === 'passed' ? 0 : status === 'pending' ? 2 : 1, directory };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { const args = parseCapacityArguments(process.argv.slice(2)); if (args.help) console.log(usage); else process.exitCode = runCapacity(args).exitCode; }
  catch { console.error('Capacity assessment stopped. Check the private plan and original evidence; no input contents were printed.'); process.exitCode = 1; }
}
