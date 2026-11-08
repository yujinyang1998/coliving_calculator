import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { privateEvidencePath } from './capture-cloud-cpu.js';
import { localProvenance, stagingContext } from './release-context.js';
import { digest, executeRelease, readJson, saveNew } from './release-runner.js';
import { withNativeCapture } from './release-capture.js';
import { runColdChecks } from './release-cold.js';
import { assessNative } from './release-native.js';
export { assessNative } from './release-native.js';
import { schemaHash } from '../migration/billing-v3-maintenance.js';
import { targetShape } from './billing-v3-historical-hosted.js';
import { runSupervisedChild, superviseHostedCli } from './hosted-runtime.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const releaseUsage = 'npm run verify:staging -- [--plan .private/verification/release-plan.json] [--check | --resume RUN_ID]. --check validates local prerequisites only. A full run deploys to staging, writes labelled staging test records, performs five identical cold uploads and keeps all evidence. Production and Free capacity are separate.';

export function parseReleaseArguments(args) {
  const options = { plan: '.private/verification/release-plan.json' }, seen = new Set();
  if (args.length === 1 && args[0] === '--help') return { help: true };
  for (let n = 0; n < args.length; n++) {
    const key = args[n];
    if (seen.has(key)) throw Error(releaseUsage); seen.add(key);
    if (key === '--check') options.check = true;
    else if (['--plan', '--resume'].includes(key) && args[n + 1] && !args[n + 1].startsWith('--')) options[key.slice(2)] = args[++n];
    else throw Error(releaseUsage);
  }
  if (options.check && options.resume) throw Error(releaseUsage);
  return options;
}

export function readReleasePlan(root, path) {
  const file = privateEvidencePath(root, path);
  let plan;
  try { plan = readJson(file); } catch { throw Error('Create the private release plan described in docs/RELEASE_VERIFICATION.md.'); }
  const allowed = ['formatVersion', 'allowStagingWrites', 'allowStagingDeployments', 'historicalTarget', 'testPaidOn', 'retainedEvidence'];
  if (!plan || plan.formatVersion !== 1 || Object.keys(plan).some(key => !allowed.includes(key))
    || plan.allowStagingWrites !== true || plan.allowStagingDeployments !== true || typeof plan.historicalTarget !== 'string'
    || !/^\d{4}-\d{2}-\d{2}$/.test(plan.testPaidOn || '') || new Date(plan.testPaidOn).toISOString().slice(0, 10) !== plan.testPaidOn) {
    throw Error('A reviewed plan must explicitly enable staging test writes/uploads and provide a historical target and valid test date.');
  }
  const target = privateEvidencePath(root, plan.historicalTarget);
  if (!existsSync(target)) throw Error('The reviewed historical target is missing.');
  try { if (!targetShape(readJson(target))) throw Error(); }
  catch { throw Error('Provide a valid reviewed current-baseline historical target before running release checks.'); }
  const retainedInputs = [];
  if (plan.retainedEvidence !== undefined) {
    if (!Array.isArray(plan.retainedEvidence) || plan.retainedEvidence.length > 64) throw Error('Retained evidence must be an explicit list of private capture/report groups.');
    for (const group of plan.retainedEvidence) {
      if (!group || Object.keys(group).some(key => !['captures', 'artifacts', 'reports'].includes(key)) || !Array.isArray(group.captures)
        || !group.captures.length || group.captures.length > 64 || !Array.isArray(group.reports) || typeof group.artifacts !== 'string') throw Error('Each retained group needs captures, artifacts and reports.');
      for (const path of [...group.captures, group.artifacts, ...group.reports]) {
        if (typeof path !== 'string') throw Error('Retained evidence paths must be private JSON files.');
        const input = privateEvidencePath(root, path); readJson(input); retainedInputs.push(input);
      }
    }
  }
  return { plan, file, target, retainedInputs };
}

/** Child logs remain private; only fixed step names/progress reach the console. */
export async function runReleaseChild(context, args, output, signal) {
  return runSupervisedChild(context, args, output, signal, { budget: context.hostedBudget, name: context.hostedStage || 'release-child' });
}

export function stagingStages(context, plan, { child = runReleaseChild, capture = withNativeCapture, cold = runColdChecks, log = console.log } = {}) {
  function journey(id, script, extra, writesData = false) {
    return { id, mutates: writesData, writesData, async run({ directory, observation, signal, runId, budget }) {
      const output = join(directory, `${id}.json`), artifacts = join(directory, 'artifacts.json');
      saveNew(artifacts, { [observation.deploymentId]: observation.artifact });
      const env = { ...context.env, CAPACITY_NETWORK_EVENTS_FILE: join(directory, 'network.jsonl') };
      const hostedContext = { ...context, env, hostedBudget: budget, hostedStage: id };
      const result = await capture({ context: hostedContext, output: join(directory, 'native.json'), artifacts, signal, log,
        work: phaseSignal => child(hostedContext, ['--import', resolve(context.root, 'tools/verification/observe-development-traffic.js'),
          resolve(context.root, script), '--output', output, ...extra(runId)], join(directory, 'process.log'), phaseSignal) });
      if (result.result.exitCode !== 0 || result.result.evidenceFinalized === false) return result.result;
      return { ...result.result, report: readJson(output) };
    } };
  }
  return [
    { id: 'deploy', mutates: true, async run({ directory, signal, budget }) {
      return child({ ...context, hostedBudget: budget, hostedStage: 'deploy' }, [resolve(context.root, 'tools/deploy.js'), '--staging'], join(directory, 'process.log'), signal);
    } },
    journey('auth', 'tools/verification/billing-v3-hosted.js', () => []),
    journey('historical-preflight', 'tools/verification/billing-v3-historical-hosted.js', id => ['--target', resolve(context.root, plan.historicalTarget), '--run-id', 'h' + id.slice(-16)]),
    journey('financial', 'tools/verification/billing-v3-hosted.js', id => ['--writes', '--run-id', 'r' + id.slice(-16)], true),
    journey('historical', 'tools/verification/billing-v3-historical-hosted.js', id => ['--writes', '--target', resolve(context.root, plan.historicalTarget), '--run-id', 'h' + id.slice(-16), '--test-paid-on', plan.testPaidOn], true),
    { id: 'recovery', async run({ directory, observation, signal, budget }) {
      const backupDirectory = join(directory, 'capture'), proofPath = join(directory, 'native-recovery.json'), logPath = join(directory, 'capture.log');
      const artifacts = join(directory, 'artifacts.json');
      saveNew(artifacts, { [observation.deploymentId]: observation.artifact });
      // The owner backup is a genuine Worker request; retain its native outcome
      // alongside the other hosted reads, including failures and slow samples.
      const hostedContext = { ...context, hostedBudget: budget, hostedStage: 'recovery' };
      const native = await capture({ context: hostedContext, output: join(directory, 'native.json'), artifacts, signal, log,
        work: phaseSignal => child({ ...hostedContext, env: { ...context.env, CAPACITY_NETWORK_EVENTS_FILE: join(directory, 'network.jsonl') } },
          ['--import', resolve(context.root, 'tools/verification/observe-development-traffic.js'),
            resolve(context.root, 'tools/migration/capture-current-v3.js'), 'v3-staging', backupDirectory], logPath, phaseSignal) });
      const captured = native.result;
      if (captured.exitCode !== 0 || captured.evidenceFinalized === false) return captured;
      const drilled = await child(hostedContext, [resolve(context.root, 'tools/migration/billing-v3-maintenance.js'), 'drill', join(backupDirectory, 'backup.json'), proofPath], join(directory, 'drill.log'), signal);
      if (drilled.exitCode !== 0 || drilled.evidenceFinalized === false) return drilled;
      const proof = readJson(proofPath), backup = readJson(join(backupDirectory, 'backup.json'));
      const valid = proof.engine === 'native-local-d1' && proof.restored === true && proof.exactRows === true && proof.exactModel === true
        && proof.backupChecksum === backup.integrity.payload && proof.rowsChecksum === backup.integrity.rows
        && proof.revision === backup.revision && proof.schemaChecksum === schemaHash(backup.schema);
      const report = { status: valid ? 'passed' : 'failed', scope: 'Exact staging snapshot restored into empty isolated native local D1.' };
      saveNew(join(directory, 'recovery.json'), report); return { report, exitCode: valid ? 0 : 1 };
    } },
    journey('ui', 'tests/e2e/billing-v3-hosted-ui.mjs', () => []),
    // Full genuine performance repetitions are unchanged; no smoke option.
    { ...journey('performance', 'tests/e2e/performance-pass-hosted.mjs', () => []), async run(input) {
      const stage = journey('performance', 'tests/e2e/performance-pass-hosted.mjs', () => ['--variant', 'candidate', '--deployment', input.observation.deploymentId]);
      return stage.run(input);
    } },
    { id: 'cold', mutates: true, async run({ directory, observation, assertUnchanged, signal, budget }) {
      return cold({ context: { ...context, hostedBudget: budget, hostedStage: 'cold' }, directory, expected: observation, assertUnchanged, signal, log }, { withCapture: capture });
    } },
    { id: 'native', async run({ directory, retainedDirectories, observation }) {
      const { merged, report, outputs } = assessNative(retainedDirectories, observation, { root: context.root, retainedEvidence: plan.retainedEvidence || [] });
      saveNew(join(directory, 'native-merged.json'), merged); saveNew(join(directory, 'native-report.json'), report);
      return { report, outputs, exitCode: report.status === 'passed' ? 0 : report.status === 'pending' ? 2 : 1 };
    } },
  ];
}

export async function runRelease(options, { root = ROOT, env = process.env, contextFactory = stagingContext,
  provenance = localProvenance, makeStages = stagingStages, log = console.log, signal } = {}) {
  const { plan, file, target, retainedInputs } = readReleasePlan(root, options.plan);
  const context = await contextFactory({ root, env });
  const inputs = [file, target, resolve(root, '.env'), context.env.COLIVING_FIREBASE_CONFIG, ...retainedInputs];
  const proof = () => {
    const value = provenance(root, inputs);
    const keys = ['COLIVING_STAGING_OWNER_EMAIL', 'COLIVING_STAGING_OWNER_PASSWORD', 'COLIVING_STAGING_RESIDENT_EMAIL', 'COLIVING_STAGING_RESIDENT_PASSWORD'];
    value.runtime = { ...value.runtime, identitiesSha256: digest(keys.map(key => context.env[key] || null)) };
    if (context.browser) {
      const executable = statSync(context.browser.executablePath);
      value.runtime.browser = { ...context.browser, playwrightSha256: digest(readFileSync(join(context.browser.moduleDir, 'package.json'))),
        executableBytes: executable.size, executableModifiedMs: executable.mtimeMs };
    }
    const { sha256: prior, ...data } = value;
    return { ...data, sha256: digest(data) };
  };
  proof();
  if (options.check) { log('Local release prerequisites passed. No authentication, cloud reads, deployments or test writes were performed.'); return { exitCode: 0 }; }
  return executeRelease({ root, context, plan, planPath: file, resume: options.resume, stages: makeStages(context, plan, { log }), provenance: proof, log, signal });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseReleaseArguments(process.argv.slice(2));
    if (options.help) console.log(releaseUsage);
    else if (options.check) process.exitCode = (await runRelease(options)).exitCode;
    else process.exitCode = (await superviseHostedCli({ name: 'staging-release', root: ROOT }, runtime => runRelease(options, { signal: runtime.signal }))).exitCode;
  }
  catch { console.error('Release stopped. Check the private plan, prerequisites, retained checkpoints and current staging state. See docs/RELEASE_VERIFICATION.md.'); process.exitCode = 1; }
}
