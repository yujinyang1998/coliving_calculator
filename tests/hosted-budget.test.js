import test from 'node:test';
import assert from 'node:assert/strict';
import { apiBudget, buildHostedBudget, cloudDiagnosticsBudget, cloudPreflightBudget, composeHostedBudgets, performanceBudget, releaseStageBudgets } from '../tools/verification/hosted-budget.js';

test('phase budgets count fixed waits once and triple only estimated work', () => {
  const plan = buildHostedBudget('example', { http: 2, backup: 1 }, 1100);
  assert.equal(plan.variableMs, 3500);
  assert.equal(plan.workMs, 11600);
  assert.equal(plan.timeoutMs, 26600);
  assert.equal(plan.cleanupMs, 15000);
  assert.throws(() => buildHostedBudget('bad', { http: -1 }));
  assert.throws(() => buildHostedBudget('bad', { unknown: 1 }));
});

test('all permitted periods fit mode-specific request budgets before writes', () => {
  for (const periods of [1, 63, 93, 94, 100]) {
    assert.equal(apiBudget({ periods }).counts.requests, 2 * periods + 13);
    assert.equal(apiBudget({ periods, mode: 'writes' }).counts.requests, 2 * periods + 113);
  }
  assert.equal(apiBudget({ periods: 100, mode: 'writes' }).counts.requests, 313);
  assert.throws(() => apiBudget({ periods: 101, mode: 'writes' }));
  assert.throws(() => apiBudget({ periods: 0 }));
  assert.throws(() => apiBudget({ periods: 1, mode: 'unsafe' }));
});

test('full performance budgets retain logins, warmups, repetitions and quiet waits', () => {
  const plan = performanceBudget({ periods: 2 });
  assert.deepEqual(plan.counts, { contexts: 26, rounds: 92, timedExecutions: 854, reportedSamples: 740, readinessOperations: 946, settles: 118 });
  assert.equal(plan.fixedMs, 177000 + 75000);
  assert.ok(plan.workMs > plan.fixedMs);
});

test('release composition never multiplies child margins again', () => {
  const child = buildHostedBudget('child', { http: 2 }, 1000);
  const parent = composeHostedBudgets('parent', [child], { http: 1 }, 500);
  assert.equal(parent.workMs, child.timeoutMs + 500 + 2250);
  const stages = releaseStageBudgets({ periods: 63 });
  assert.equal(stages.financial.counts.requests, 239);
  assert.equal(stages.cold.workload.upload, 5);
  assert.equal(stages.cold.fixedMs, 85000);
  assert.equal(stages.performance.counts.reportedSamples, 740);
  assert.throws(() => releaseStageBudgets({ periods: 99 }));
  assert.doesNotThrow(() => releaseStageBudgets({ periods: 100, periodGrowth: 0 }));
});

test('diagnostic probes stay outside API coverage and control requests/flush count once', () => {
  const plan = cloudDiagnosticsBudget(2);
  assert.deepEqual(plan.workload, { http: 6 });
  assert.deepEqual(plan.counts, { diagnosticProbes: 2, diagnosticCollectors: 2, diagnosticControlRequests: 4 });
  assert.equal(plan.fixedMs, 5000 + 2 * 12000);
  assert.equal(plan.workMs, 5000 + 2 * 12000 + 3 * 6 * 750);
  assert.equal(apiBudget({ periods: 63 }).counts.requests, 139);
  for (const count of [0, 3, 1.5]) assert.throws(() => cloudDiagnosticsBudget(count));
});

test('collector-only budgets reserve discovery separately and preserve one shared cleanup allowance',()=>{
  for(const targets of [1,2]) {
    const lifecycle=cloudDiagnosticsBudget(targets),preflight=cloudPreflightBudget(targets);
    assert.equal(preflight.discoveryMs,120000);assert.equal(preflight.workMs,120000+lifecycle.workMs);
    assert.equal(preflight.timeoutMs,preflight.workMs+15000);assert.equal(preflight.fixedMs,5000+targets*12000);
    assert.deepEqual(preflight.workload,{http:targets*3});assert.deepEqual(preflight.counts,lifecycle.counts);
    assert.equal(preflight.childMs,undefined);assert.equal(preflight.children,undefined);
  }
  assert.throws(()=>cloudPreflightBudget(0));assert.throws(()=>cloudPreflightBudget(3));
});
