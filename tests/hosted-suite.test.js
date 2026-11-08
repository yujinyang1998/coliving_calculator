import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { hostedSuitePlan, parseHostedSuiteArguments, runHostedSuite } from '../tools/verification/hosted.js';

test('hosted default runs full staging API, staging UI and production UI without writes', () => {
  assert.deepEqual(parseHostedSuiteArguments([]), { target: 'all' });
  assert.deepEqual(parseHostedSuiteArguments(['--diagnose']), { target: 'all', diagnose: true });
  for (const args of [['--diagnose', '--target', 'staging'], ['--target', 'staging', '--diagnose']])
    assert.deepEqual(parseHostedSuiteArguments(args), { target: 'staging', diagnose: true });
  assert.deepEqual(hostedSuitePlan('all').steps.map(step => step.id), ['staging-api', 'staging-ui', 'production-ui']);
  assert.deepEqual(hostedSuitePlan('production').steps.map(step => step.id), ['production-ui']);
  for (const args of [['--writes'], ['--target', 'bad'], ['--target', 'all', '--smoke'], ['--diagnose', '--diagnose'],
    ['--target', 'all', '--target', 'staging'], ['--help', '--diagnose'], ['--diagnose', 'false']]) assert.throws(() => parseHostedSuiteArguments(args));
});

test('diagnostic suite freezes native reconciliation and visibility work without changing journeys', () => {
  for (const target of ['all', 'staging', 'production']) {
    const normal = hostedSuitePlan(target), diagnosed = hostedSuitePlan(target, { diagnose: true });
    const targets = target === 'all' ? 2 : 1;
    assert.deepEqual(diagnosed.steps, normal.steps);
    const queries = target === 'all' ? 331 : target === 'staging' ? 285 : 46;
    assert.equal(diagnosed.budget.workMs - normal.budget.workMs, 5000 + targets * 12000 + 120000 + 3 * (targets * 4 + queries) * 750);
    assert.equal(diagnosed.budget.fixedMs - normal.budget.fixedMs, 5000 + targets * 12000 + 120000);
    assert.equal(diagnosed.budget.counts.persistedMaximumQueries, queries);
    assert.equal(diagnosed.budget.counts.diagnosticProbes, targets);
    assert.deepEqual(diagnosed.diagnosticTargets, target === 'all' ? ['staging', 'production'] : [target]);
  }
});

test('collector preflight requires diagnose and never includes account journeys or their budgets', () => {
  assert.deepEqual(parseHostedSuiteArguments(['--target', 'production', '--preflight-only', '--diagnose']),
    { target: 'production', preflightOnly: true, diagnose: true });
  for (const args of [['--preflight-only'], ['--target','production','--preflight-only'], ['--diagnose','--preflight-only','--preflight-only']])
    assert.throws(() => parseHostedSuiteArguments(args));
  for (const target of ['all','staging','production']) {
    const plan=hostedSuitePlan(target,{diagnose:true,preflightOnly:true}), targets=target==='all'?2:1;
    assert.deepEqual(plan.steps,[]); assert.equal(plan.budget.discoveryMs,120000);
    assert.equal(plan.budget.phase,'hosted-cloud-preflight'); assert.equal(plan.budget.childMs,undefined);
    assert.equal(plan.budget.workMs,120000+5000+targets*12000+3*targets*4*750);
    assert.equal(plan.budget.workload.http,targets*4);assert.equal(plan.budget.cleanupMs,15000);
    assert.equal(plan.budget.counts.diagnosticProbes,targets);
  }
  assert.throws(()=>hostedSuitePlan('production',{preflightOnly:true}));
});

test('a silent live miss is reconciled once during work before bounded finalization, without replay', async t => {
  for (const denied of [false, true]) await t.test(denied ? 'denied' : 'recovered', async t => {
    const { root, options } = suiteFixture(t); options.target = 'production';
    const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', endedAt = '2026-11-07T14:44:52.823Z';
    const order = []; let recovered = false, attempts = 0;
    const result = await runHostedSuite(options, { root, log() {}, now: () => Date.parse(endedAt) + 500,
      readClients: async files => {
        assert.equal(files.length, 1); assert(files[0].endsWith('production-ui.process.log.supervision.json.diagnostics.jsonl'));
        return new Map([[id, { complete: true, endedAt }]]);
      },
      wait: async milliseconds => { order.push('visibility'); assert.equal(milliseconds, 119500); },
      startDiagnostics: () => ({ ready() {}, snapshot: () => ({ ready: true, status: 'running' }),
        missingRequestIds: () => recovered ? [] : [id],
        async reconcile(clients) {
          assert(clients.get(id)); order.push('query');
          if (denied) throw Object.assign(Error('private'), { code: 'HOSTED_PERSISTED_QUERY_DENIED' });
          recovered = true; return { reconciliation: { recovered: 1 } };
        },
        async finalize() { order.push('finalize'); return { exitCode: denied ? 1 : 0, evidenceFinalized: true,
          report: { status: denied ? 'failed' : 'passed', ready: true, failureCode: denied ? 'HOSTED_PERSISTED_QUERY_DENIED' : undefined } }; },
      }),
      async child(_context, args) { attempts++; order.push('journey'); writeFileSync(args[2], JSON.stringify({ status: 'passed' })); return { exitCode: 0 }; },
    });
    assert.equal(attempts, 1); assert.deepEqual(order, ['journey', 'visibility', 'query', 'finalize']);
    assert.equal(result.exitCode, denied ? 1 : 0);
    if (denied) assert.equal(result.report.failure, 'HOSTED_PERSISTED_QUERY_DENIED');
    else assert.equal(result.report.cloudDiagnostics.reconciliation.recovered, 1);
    assert.doesNotMatch(JSON.stringify(result.report), /private\"/);
  });
});

test('successful collector preflight finalizes its selected collectors but never claims account verification', async t=>{
  const {root,options}=suiteFixture(t);options.target='production';options.preflightOnly=true;
  const order=[],messages=[];
  const result=await runHostedSuite(options,{root,log:value=>messages.push(value),
    startDiagnostics({target}){assert.equal(target,'production');return{snapshot:()=>({ready:true,status:'running'}),ready(){order.push('ready');},
      async finalize({failed}){assert.equal(failed,false);order.push('finalize');return{report:{status:'passed',ready:true,complete:true,remoteCleanup:'deleted'},exitCode:0,evidenceFinalized:true};}};},
    child(){assert.fail('Preflight must never run an account journey');}});
  assert.equal(result.exitCode,0);assert.deepEqual(order,['ready','finalize']);assert.equal(result.report.kind,'hosted-cloud-preflight');
  assert.equal(result.report.accountVerification,'not-run');assert.deepEqual(result.report.steps,[]);
  assert.equal(result.report.cloudDiagnostics.status,'passed');assert.equal(result.report.cloudDiagnostics.collectors[0].remoteCleanup,'deleted');
  assert.ok(messages.at(-1).startsWith('Cloud preflight passed'));assert.ok(messages.every(value=>!value.includes('Hosted accounts passed')));
});

test('collector preflight cannot pass when shutdown or remote cleanup fails after readiness',async t=>{
  const {root,options}=suiteFixture(t);options.target='production';options.preflightOnly=true;
  const result=await runHostedSuite(options,{root,log(){},startDiagnostics(){return{snapshot:()=>({ready:true,status:'running'}),ready(){},
    finalize(){return{report:{status:'failed',ready:true,complete:false,failureCode:'HOSTED_CLOUD_CLOSE_FAILED',remoteCleanup:'deleted'},exitCode:1,evidenceFinalized:false};}};},
    child(){assert.fail('Preflight must never run an account journey');}});
  assert.equal(result.exitCode,1);assert.equal(result.report.accountVerification,'not-run');assert.deepEqual(result.report.steps,[]);
  assert.equal(result.report.failure,'HOSTED_CLOUD_CLOSE_FAILED');assert.equal(result.report.cloudDiagnostics.status,'failed');
});

test('collector preflight refuses an otherwise passing finalizer without positive deletion evidence',async t=>{
  const {root,options}=suiteFixture(t);options.target='staging';options.preflightOnly=true;
  const result=await runHostedSuite(options,{root,log(){},startDiagnostics(){return{snapshot:()=>({ready:true,status:'running'}),ready(){},
    finalize(){return{report:{status:'passed',ready:true,complete:true,remoteCleanup:'unknown'},exitCode:0,evidenceFinalized:true};}};},
    child(){assert.fail('Preflight must never run an account journey');}});
  assert.equal(result.exitCode,1);assert.equal(result.report.accountVerification,'not-run');
  assert.equal(result.report.cloudDiagnostics.status,'failed');assert.equal(result.report.failure,'CLOUD_DIAGNOSTIC_INCOMPLETE');
});

test('collector preflight preserves a failed readiness result and finalizes without any account fallback',async t=>{
  const {root,options}=suiteFixture(t);options.target='production';options.preflightOnly=true;let finalized=0;
  const result=await runHostedSuite(options,{root,log(){},startDiagnostics(){return{snapshot:()=>({ready:false,status:'failed',failureCode:'HOSTED_CLOUD_STREAM_ERROR'}),
    ready(){throw Object.assign(Error('private connection details'),{code:'HOSTED_CLOUD_STREAM_ERROR'});},
    finalize(){finalized++;return{report:{status:'failed',ready:false,complete:false,remoteCleanup:'deleted',failureCode:'HOSTED_CLOUD_STREAM_ERROR'},exitCode:1,evidenceFinalized:true};}};},
    child(){assert.fail('Failed collector readiness must never fall back to accounts');}});
  assert.equal(result.report.failure,'HOSTED_CLOUD_STREAM_ERROR');assert.equal(result.exitCode,1);assert.equal(finalized,1);
  assert.equal(result.report.accountVerification,'not-run');assert.deepEqual(result.report.steps,[]);
  assert.doesNotMatch(JSON.stringify(result.report),/private connection details/);
});

test('suite stops on first failed attempt and retains the earlier reports', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hosted-suite-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let attempts = 0;
  const result = await runHostedSuite({ target: 'all', output: '.private/run/summary.json' }, { root, log() {},
    startDiagnostics() { assert.fail('Normal mode must not open a cloud collector'); },
    async child(context, args) {
      assert.equal(args.length, 3); assert.equal(args[1], '--output');
      assert.equal(args.some(arg => arg === '--writes' || arg.includes('deploy')), false);
      const passed = ++attempts === 1;
      writeFileSync(args[2], JSON.stringify({ status: passed ? 'passed' : 'failed', counts: { requests: 139 } }));
      return { exitCode: passed ? 0 : 1, reason: passed ? null : 'ECONNRESET' };
    } });
  assert.equal(result.exitCode, 1); assert.equal(attempts, 2);
  assert.equal(result.report.failure, 'ECONNRESET'); assert.equal(result.report.steps[1].failure, 'ECONNRESET');
  assert.equal(JSON.parse(readFileSync(join(root, '.private/run/summary.json'))).steps.length, 2);
});

function suiteFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hosted-diagnostic-suite-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { root, options: { target: 'all', diagnose: true, output: '.private/run/summary.json' } };
}

test('all required collectors are ready before a single full attempt and route only matching registrations', async t => {
  const { root, options } = suiteFixture(t), order = [], registrations = []; let handler, disposed = false;
  const result = await runHostedSuite(options, { root, log() {}, snapshot: () => ({ schemaVersion: 1, complete: true }),
    setRequestHandler(value) { handler = value; return () => { disposed = true; }; },
    async startDiagnostics({ target, output }) {
      let ready = false; order.push(`start-${target}`); assert.match(output, new RegExp(`${target}\\.cloud-diagnostics\\.json$`));
      return { snapshot: () => ({ ready, status: 'running' }),
        async ready() { ready = true; order.push(`ready-${target}`); },
        registerRequest(value) { registrations.push({ target, ...value }); },
        async finalize({ failed }) { assert.equal(failed, false); order.push(`finalize-${target}`); return { report: { status: 'passed', ready }, exitCode: 0, evidenceFinalized: true }; } };
    },
    async child(_context, args) {
      const name = args[0].endsWith('billing-v3-hosted.js') ? 'staging-api' : args[0].endsWith('billing-v3-hosted-ui.mjs') ? 'staging-ui' : 'production-ui';
      order.push(name); await handler({ id: '11111111-1111-4111-8111-111111111111', target: name.startsWith('staging') ? 'staging' : 'production' });
      writeFileSync(args[2], JSON.stringify({ status: 'passed', checks: [{ id: 'no-state-change', passed: true }] }));
      return { exitCode: 0, evidenceFinalized: true };
    } });
  assert.equal(result.exitCode, 0); assert.equal(disposed, true);
  assert.deepEqual(order.slice(0, 7), ['start-staging', 'ready-staging', 'start-production', 'ready-production', 'staging-api', 'staging-ui', 'production-ui']);
  assert.deepEqual(registrations.map(row => row.target), ['staging', 'staging', 'production']);
  assert.equal(result.report.steps.length, 3); assert.equal(result.report.cloudDiagnostics.collectors.length, 2);
  assert.ok(result.report.cloudDiagnostics.collectors.every(row => row.status === 'passed' && row.evidenceFinalized));
  assert.equal(result.report.diagnostics.complete, true);
  await assert.rejects(handler({ id: '11111111-1111-4111-8111-111111111111', target: 'other' }), { code: 'CLOUD_DIAGNOSTIC_TARGET_UNAVAILABLE' });
});

test('collector readiness failure prevents every journey and finalizes all opened collectors', async t => {
  const { root, options } = suiteFixture(t), finalized = [];
  const result = await runHostedSuite(options, { root, log() {},
    async startDiagnostics({ target }) { return { snapshot: () => ({ status: 'running', ready: target === 'staging' }),
      async ready() { if (target === 'production') throw Object.assign(Error('private transport details'), { code: 'CLOUD_DIAGNOSTIC_READINESS_FAILED' }); },
      async finalize({ failed }) { assert.equal(failed, true); finalized.push(target); return { report: { status: 'passed' }, exitCode: 0, evidenceFinalized: true }; } }; },
    child() { assert.fail('Readiness must precede child work'); } });
  assert.equal(result.exitCode, 1); assert.equal(result.report.failure, 'CLOUD_DIAGNOSTIC_READINESS_FAILED');
  assert.deepEqual(finalized, ['staging', 'production']); assert.equal(result.report.steps.length, 0);
  assert.doesNotMatch(JSON.stringify(result.report), /private transport details/);
});

test('a resolved readiness call without positive evidence cannot start a journey', async t => {
  const { root, options } = suiteFixture(t); options.target = 'production'; let finalized = false;
  const result = await runHostedSuite(options, { root, log() {},
    async startDiagnostics() { return { snapshot: () => ({ status: 'running', ready: false }), ready() {},
      async finalize() { finalized = true; return { report: { status: 'passed' }, exitCode: 0, evidenceFinalized: true }; } }; },
    child() { assert.fail('Positive readiness evidence is required'); } });
  assert.equal(finalized, true); assert.equal(result.report.failure, 'HOSTED_CLOUD_READINESS_UNVERIFIED');
  assert.equal(result.report.failurePhase, 'production-diagnostic-readiness'); assert.equal(result.report.cloudDiagnostics.status, 'failed');
});

test('both collectors finalize concurrently after failure and cleanup never replaces primary reason', { timeout: 3000 }, async t => {
  const { root, options } = suiteFixture(t); let started = 0, release;
  const together = new Promise(resolve => { release = resolve; });
  const result = await runHostedSuite(options, { root, log() {},
    async startDiagnostics({ target }) { return { snapshot: () => ({ status: 'running', ready: true }), ready() {},
      async finalize({ failed }) {
        assert.equal(failed, true); if (++started === 2) release(); await together;
        if (target === 'staging') throw Object.assign(Error('private cleanup text'), { code: 'CLOUD_DIAGNOSTIC_DELETE_FAILED' });
        return { report: { status: 'passed' }, exitCode: 0, evidenceFinalized: true };
      } }; },
    async child(_context, args) { writeFileSync(args[2], JSON.stringify({ status: 'failed', failure: 'BROWSER_CHECK_FAILED' })); return { exitCode: 1, reason: 'ECONNRESET', evidenceFinalized: true }; } });
  assert.equal(started, 2); assert.equal(result.report.steps.length, 1); assert.equal(result.report.failure, 'ECONNRESET');
  assert.deepEqual(result.report.cleanupFailures, [{ target: 'staging', code: 'CLOUD_DIAGNOSTIC_DELETE_FAILED' }]);
  assert.equal(result.report.cloudDiagnostics.collectors[1].status, 'passed');
  assert.doesNotMatch(JSON.stringify(result.report), /private cleanup text/);
});

test('missing child evidence and collector finalization failure cannot produce a passing suite', async t => {
  const { root, options } = suiteFixture(t); options.target = 'production';
  const result = await runHostedSuite(options, { root, log() {},
    async startDiagnostics() { return { snapshot: () => ({ status: 'running', ready: true }), ready() {},
      async finalize() { return { report: { status: 'failed', failureCode: 'CLOUD_DIAGNOSTIC_EVENT_MISSING' }, exitCode: 1, evidenceFinalized: true }; } }; },
    async child() { return { exitCode: 0, evidenceFinalized: true }; } });
  assert.equal(result.report.failure, 'HOSTED_CHILD_REPORT_UNAVAILABLE');
  assert.equal(result.report.cloudDiagnostics.collectors[0].failureCode, 'CLOUD_DIAGNOSTIC_EVENT_MISSING');
  assert.equal(result.exitCode, 1);
});
