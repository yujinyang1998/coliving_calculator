import test from 'node:test';
import assert from 'node:assert/strict';
import { Miniflare, convertV4MiniflareOptions, Log, LogLevel } from 'miniflare';
import { fictionalModel, nativeD1 } from './helpers/billing-v3.js';
import { createBillingV3Api } from '../apps/api/billing-v3.js';
import { createBillingV3Repository, planModelChanges } from '../packages/billing-v3/repository.js';
import { modelSchemaSQL } from '../packages/billing-v3/storage-schema.js';

const issuer = 'https://securetoken.google.com/scope-cache-fictional';
const claims = actor => ({ issuer, subject: `subject-${actor}`, email: `${actor.toLowerCase()}@example.test` });
const periods = [{ collection: 'billingPeriods' }];

async function fixture(t, extend = () => {}) {
  const db = nativeD1(); db.sqlite.exec(modelSchemaSQL()); t.after(() => db.sqlite.close());
  const model = fictionalModel();
  model.loginIdentities = model.members.map(row => ({ id: `identity-${row.id}`, memberId: row.id, provider: 'firebase', active: true, ...claims(row.id) }));
  model.billingPeriods = ['z-first', 'a-second', 'm-third'].map((id, index) => ({ id, month: '2024-01', start: '2024-01-01', end: '2024-01-31', order: index,
    status: 'open', label: id, checklist: [], sourceEvidence: { fictional: true, nested: { ordinal: index } } }));
  extend(model);
  const repository = createBillingV3Repository(db); await repository.importModel(model);
  const sessions = Object.fromEntries(await Promise.all(['A', 'B', 'C'].map(async actor => [actor, await repository.identity(claims(actor))])));
  db.batches.length = 0;
  return { db, model, repository, sessions };
}

const collectionReads = (db, table = 'bv3_billing_periods') => db.batches.flat().filter(row => row.sql.startsWith('SELECT ') && row.sql.includes(` FROM ${table} WHERE `));
const forbidden = error => error.status === 403 && error.code === 'FORBIDDEN';

test('trusted field projections preserve false, zero and raw order without borrowing full cached rows', async t => {
  const { db, repository, sessions } = await fixture(t, model => {
    model.attendance = [
      { id: 'later-id', memberId: 'A', mode: 'calendar', date: '2024-01-01', present: false, status: 'confirmed', sourceEvidence: { private: true } },
      { id: 'earlier-id', memberId: 'A', mode: 'count', periodId: model.billingPeriods[0].id, days: 0, status: 'confirmed' },
    ];
  });
  const selection = [{ collection: 'attendance', fields: ['present', 'days', 'status'] }];
  await repository.readScope(sessions.A, [{ collection: 'attendance' }], { cache: true });
  const first = await repository.readScope(sessions.A, selection, { cache: true });
  assert.deepEqual(first.state.attendance, [{ id: 'later-id', present: false, status: 'confirmed' }, { id: 'earlier-id', days: 0, status: 'confirmed' }]);
  const reads = db.batches.length;
  assert.deepEqual((await repository.readScope(sessions.A, selection, { cache: true })).state, first.state);
  assert.equal(db.batches.length, reads + 1, 'projected hits still check the current authorized metadata');
  assert.equal((await repository.readScope(sessions.A, [{ collection: 'attendance' }], { cache: true })).state.attendance[0].sourceEvidence.private, true);
  for (const fields of [[], ['status', 'status'], ['unknown'], ['status; DROP TABLE bv3_attendance'], 'status']) {
    await assert.rejects(repository.readScope(sessions.A, [{ collection: 'attendance', fields }]), /scope fields/i);
  }
  await assert.rejects(repository.readScope(sessions.A, [{ collection: 'attendance', fields: ['status'] }, { collection: 'attendance' }]), /consistent scope fields/i);
  await assert.rejects(repository.readScope(sessions.A, [{ collection: 'members', fields: ['id'] }]), /member/i);
});

test('projected and detached before states cannot plan or replay a command, while full partial scopes remain writable', async t => {
  const command = { householdId: 'fictional-home', commandId: 'already-saved', expectedRevision: 0, type: 'setExpectedBills', categories: ['internet'] };
  const { db, repository, sessions } = await fixture(t, model => {
    model.household.revision = 1;
    model.commandHistory = [{ id: 'saved-receipt', kind: 'command', commandId: command.commandId, actorId: 'A', type: command.type,
      revision: 1, requestJson: command, resultJson: { saved: true } }];
  });
  assert.equal((await repository.receipt(sessions.A, command)).replayed, true, 'a genuine matching receipt exists');
  const projected = (await repository.readScope(sessions.A, [{ collection: 'billingPeriods', fields: ['id', 'label'] }])).state;
  const full = (await repository.readScope(sessions.A, periods)).state;
  const prepare = db.prepare.bind(db); let storageAccesses = 0;
  db.prepare = sql => { storageAccesses++; return prepare(sql); };
  for (const before of [projected, structuredClone(projected), structuredClone(full)]) {
    const next = structuredClone(before); next.household.revision++;
    assert.throws(() => planModelChanges(before, next), error => error.code === 'READ_ONLY_SCOPE');
    const accesses = storageAccesses;
    await assert.rejects(repository.commitScope(sessions.A, command, before, next), error => error.code === 'READ_ONLY_SCOPE');
    assert.equal(storageAccesses, accesses, 'refusal precedes even a successful receipt lookup');
  }
  const next = structuredClone(full); next.household.revision++;
  next.billingPeriods[0].label = 'Full fields remain editable';
  assert.ok(planModelChanges(full, next).some(row => row.sql.startsWith('INSERT INTO bv3_billing_periods')));
});

test('opted-in repeated scope reads reuse collection rows while preserving actual SQLite results', async t => {
  const { db, repository, sessions } = await fixture(t);
  const first = await repository.readScope(sessions.A, periods, { cache: true });
  const second = await repository.readScope(sessions.A, periods, { cache: true });
  assert.deepEqual(second.state, first.state);
  assert.equal(collectionReads(db).length, 1, 'a repeated authorized scope must not reread the collection');
  assert.equal(db.batches.filter(batch => batch.some(row => row.sql.startsWith('SELECT h.*'))).length >= 2, true, 'each request still checks its authorized household header');
});

test('cache hits return detached evidence and preserve saved ordinal metadata without modifying SQLite', async t => {
  const { db, repository, sessions } = await fixture(t);
  db.sqlite.exec("UPDATE bv3_billing_periods SET ordinal=CASE id WHEN 'z-first' THEN 100 WHEN 'a-second' THEN 5 ELSE 70 END");
  const raw = db.sqlite.prepare('SELECT * FROM bv3_billing_periods ORDER BY ordinal').all();
  const baseline = await repository.readScope(sessions.A, periods);
  const first = await repository.readScope(sessions.A, periods, { cache: true });
  first.state.billingPeriods[0].sourceEvidence.nested.ordinal = 999;
  first.state.billingPeriods[0].label = 'mutated by projection';
  first.state.members[0].name = 'mutated member';
  first.state.household.roomNames.shared = 'mutated room';
  const hit = await repository.readScope(sessions.A, periods, { cache: true });
  assert.deepEqual(hit.state, baseline.state);
  assert.deepEqual(hit.state.billingPeriods.map(row => row.id), ['a-second', 'm-third', 'z-first']);
  assert.notStrictEqual(hit.state.billingPeriods[0].sourceEvidence, first.state.billingPeriods[0].sourceEvidence);
  const next = structuredClone(hit.state); next.household.revision++;
  next.billingPeriods.find(row => row.id === 'z-first').label = 'edited';
  const change = planModelChanges(hit.state, next).find(row => row.sql.startsWith('INSERT INTO bv3_billing_periods'));
  assert.equal(JSON.parse(change.params[0])[0].ordinal, 100, 'a cached read retains raw ordinals for the existing storage planner');
  assert.deepEqual(db.sqlite.prepare('SELECT * FROM bv3_billing_periods ORDER BY ordinal').all(), raw);
});

test('default scopes and owner backups remain uncached even after an opted-in fill', async t => {
  const { db, repository, sessions } = await fixture(t);
  await repository.readScope(sessions.A, periods, { cache: true }); db.batches.length = 0;
  await repository.readScope(sessions.A, periods); await repository.readScope(sessions.A, periods);
  await repository.load(sessions.A); await repository.load(sessions.A);
  assert.equal(collectionReads(db).length, 4);
});

test('revision changes invalidate collection rows and use the actual coherent refill snapshot', async t => {
  const { db, repository, sessions } = await fixture(t);
  await repository.readScope(sessions.A, periods, { cache: true });
  db.sqlite.exec('UPDATE bv3_households SET revision=1');
  let refilled = false;
  db.beforeBatch = statements => {
    if (!refilled && statements.some(row => row.sql.startsWith('SELECT * FROM bv3_billing_periods '))) {
      refilled = true;
      db.sqlite.exec("UPDATE bv3_households SET revision=2; UPDATE bv3_billing_periods SET label='coherent new snapshot' WHERE id='z-first'");
    }
  };
  const changed = await repository.readScope(sessions.A, periods, { cache: true });
  assert.equal(changed.state.household.revision, 2);
  assert.equal(changed.state.billingPeriods.find(row => row.id === 'z-first').label, 'coherent new snapshot');
  const reads = collectionReads(db).length;
  assert.deepEqual((await repository.readScope(sessions.A, periods, { cache: true })).state, changed.state);
  assert.equal(collectionReads(db).length, reads, 'refill stores its own atomic header, not the earlier fresh-check context');
});

test('fresh header and members expose same-revision pause, role and household changes', async t => {
  const { db, repository, sessions } = await fixture(t);
  await repository.readScope(sessions.B, periods, { cache: true });
  db.sqlite.exec("UPDATE bv3_households SET writes_paused=1,name='Paused fictional household'; UPDATE bv3_members SET role='owner',name='New displayed role' WHERE id='B'");
  const hit = await repository.readScope(sessions.B, periods, { cache: true });
  assert.equal(hit.state.household.revision, 0);
  assert.equal(hit.state.household.writesPaused, true);
  assert.equal(hit.state.household.name, 'Paused fictional household');
  assert.equal(hit.state.members.find(row => row.id === 'B').role, 'owner');
  assert.equal(hit.state.members.find(row => row.id === 'B').name, 'New displayed role');
});

test('cached reads never preserve revoked identity or membership authorization', async t => {
  for (const target of ['identity', 'member']) {
    const { db, repository, sessions } = await fixture(t);
    await repository.readScope(sessions.B, periods, { cache: true });
    db.sqlite.exec(target === 'identity' ? "UPDATE bv3_login_identities SET active=0 WHERE id='identity-B'" : "UPDATE bv3_members SET active=0 WHERE id='B'");
    await assert.rejects(() => repository.readScope(sessions.B, periods, { cache: true }), forbidden);
  }
});

test('DB bindings, actors, identities and selectors cannot borrow another cached scope', async t => {
  const first = await fixture(t), second = await fixture(t, model => { model.billingPeriods[0].label = 'different database'; });
  const repo = first.repository, session = first.sessions.A;
  await repo.readScope(session, periods, { cache: true });
  const separate = await second.repository.readScope(second.sessions.A, periods, { cache: true });
  assert.equal(separate.state.billingPeriods[0].label, 'different database');
  const actorReads = collectionReads(first.db).length;
  await repo.readScope(first.sessions.B, periods, { cache: true });
  assert.equal(collectionReads(first.db).length, actorReads + 1, 'another authenticated actor has a separate scope entry');
  for (const field of ['identityId', 'issuer', 'subject', 'provider', 'householdId']) {
    await assert.rejects(() => repo.readScope({ ...session, [field]: 'not-the-authorized-value' }, periods, { cache: true }), forbidden);
  }
  for (const id of ['z-first', 'a-second']) {
    const scope = [{ collection: 'billingPeriods', whereSQL: 'id=?', params: [id] }];
    assert.deepEqual((await repo.readScope(session, scope, { cache: true })).state.billingPeriods.map(row => row.id), [id]);
  }
  const limited = [{ collection: 'billingPeriods', orderBy: 'id DESC', limit: 1 }];
  assert.deepEqual((await repo.readScope(session, limited, { cache: true })).state.billingPeriods.map(row => row.id), ['z-first']);
});

test('request-local wrappers share cached rows only through the explicitly supplied raw binding', async t => {
  const { db, sessions } = await fixture(t);
  const wrapper = () => ({ prepare: sql => db.prepare(sql), batch: statements => db.batch(statements), withSession() { return this; } });
  const first = createBillingV3Repository(wrapper(), { cacheBinding: db });
  const second = createBillingV3Repository(wrapper(), { cacheBinding: db });
  await first.readScope(sessions.A, periods, { cache: true });
  await second.readScope(sessions.A, periods, { cache: true });
  assert.equal(collectionReads(db).length, 1);
});

test('actual API startup requests reuse raw DB scopes despite a new measured wrapper per request', async t => {
  const { db } = await fixture(t); let identityChecks = 0;
  const api = createBillingV3Api({ verifyIdentity: async () => { identityChecks++; return claims('A'); } });
  const env = { DB: db, AUTH_PROVIDER: 'firebase', APP_ENV: 'staging' };
  const read = async () => {
    const response = await api.fetch(new Request('https://fictional.example.test/api/v3/startup?section=home'), env);
    assert.equal(response.status, 200); return response.json();
  };
  const first = await read(), second = await read();
  assert.deepEqual(second, first); assert.equal(identityChecks, 2);
  assert.equal(collectionReads(db).length, 2, 'one complete index read and one selected-period read fill the two startup scopes');
});

test('a failed fill cannot poison a later successful scope or turn it into a false hit', async t => {
  const { db, repository, sessions } = await fixture(t);
  db.failAt = 2;
  await assert.rejects(() => repository.readScope(sessions.A, periods, { cache: true }), error => error.code === 'STORAGE');
  db.failAt = -1; db.batches.length = 0;
  db.sqlite.exec("UPDATE bv3_billing_periods SET label='recovered' WHERE id='z-first'");
  const recovered = await repository.readScope(sessions.A, periods, { cache: true });
  assert.equal(recovered.state.billingPeriods[0].label, 'recovered');
  assert.deepEqual((await repository.readScope(sessions.A, periods, { cache: true })).state, recovered.state);
  assert.equal(collectionReads(db).length, 1);
});

test('an older in-flight metadata check cannot reinsert a cache entry replaced by a newer snapshot', { timeout: 3000 }, async t => {
  const { db, repository, sessions } = await fixture(t);
  await repository.readScope(sessions.A, periods, { cache: true });
  const batch = db.batch.bind(db); let pauseNextMetadata = true, release, captured;
  const metadataCaptured = new Promise(resolve => { captured = resolve; });
  const released = new Promise(resolve => { release = resolve; });
  db.batch = async statements => {
    const result = await batch(statements);
    if (pauseNextMetadata && statements.length === 2 && statements[0].sql.startsWith('SELECT h.*')) {
      pauseNextMetadata = false; captured(); await released;
    }
    return result;
  };
  const delayed = repository.readScope(sessions.A, periods, { cache: true });
  await metadataCaptured;
  try {
    db.sqlite.exec("UPDATE bv3_households SET revision=1; UPDATE bv3_billing_periods SET label='newer cached snapshot' WHERE id='z-first'");
    const current = await repository.readScope(sessions.A, periods, { cache: true });
    assert.equal(current.state.household.revision, 1);
    assert.equal(current.state.billingPeriods[0].label, 'newer cached snapshot');
  } finally { release(); }
  const older = await delayed;
  assert.equal(older.state.household.revision, 0, 'the delayed read remains consistent with its own authorized metadata snapshot');
  const reads = collectionReads(db).length;
  const newest = await repository.readScope(sessions.A, periods, { cache: true });
  assert.equal(newest.state.household.revision, 1);
  assert.equal(newest.state.billingPeriods[0].label, 'newer cached snapshot');
  assert.equal(collectionReads(db).length, reads, 'a completing older hit must not displace the newer cached collection');
});

test('cache entry eviction is bounded and recently used scopes survive older entries', async t => {
  const { db, repository, sessions } = await fixture(t);
  const scope = index => [{ collection: 'billingPeriods', whereSQL: 'id<>?', params: [`fictional-selector-${index}`] }];
  for (let index = 0; index < 64; index++) await repository.readScope(sessions.A, scope(index), { cache: true });
  await repository.readScope(sessions.A, scope(0), { cache: true });
  await repository.readScope(sessions.A, scope(64), { cache: true });
  const filled = collectionReads(db).length;
  await repository.readScope(sessions.A, scope(0), { cache: true });
  assert.equal(collectionReads(db).length, filled, 'recently read scope remains available');
  await repository.readScope(sessions.A, scope(1), { cache: true });
  assert.equal(collectionReads(db).length, filled + 1, 'the least recently used scope is evicted at the bound');
});

test('oversized evidence bypasses the cache without truncating current records', async t => {
  const padding = 'x'.repeat(9 * 1024 * 1024);
  const { db, repository, sessions } = await fixture(t, model => { model.billingPeriods[0].sourceEvidence = { padding }; });
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await repository.readScope(sessions.A, periods, { cache: true });
    assert.equal(result.state.billingPeriods[0].sourceEvidence.padding, padding);
  }
  assert.equal(collectionReads(db).length, 2, 'a value over the byte cap is not retained');
});

test('aggregate cache byte pressure evicts old scopes before the entry-count limit', async t => {
  const { db, repository, sessions } = await fixture(t, model => {
    const prototype = model.billingPeriods[0];
    model.billingPeriods = Array.from({ length: 8 }, (_, index) => ({ ...prototype, id: `large-${index}`, order: index, sourceEvidence: { padding: 'x'.repeat(1200000) } }));
  });
  const scope = index => [{ collection: 'billingPeriods', whereSQL: 'id=?', params: [`large-${index}`] }];
  for (let index = 0; index < 8; index++) await repository.readScope(sessions.A, scope(index), { cache: true });
  const reads = collectionReads(db).length;
  await repository.readScope(sessions.A, scope(7), { cache: true });
  assert.equal(collectionReads(db).length, reads, 'the latest bounded entry is retained');
  await repository.readScope(sessions.A, scope(0), { cache: true });
  assert.equal(collectionReads(db).length, reads + 1, 'combined retained bytes require eviction with only eight scope keys');
});

function schemaStatements(sql) {
  const statements = []; let pending = '';
  for (const line of sql.split(/\r?\n/)) {
    if (/^\s*--/.test(line) || !line.trim()) continue;
    pending += line + '\n';
    if (/^\s*CREATE TRIGGER/.test(pending) ? /END;\s*$/.test(pending) : /;\s*$/.test(pending)) { statements.push(pending.trim()); pending = ''; }
  }
  assert.equal(pending.trim(), '', 'complete current schema statements required'); return statements;
}

test('real local Miniflare D1 returns identical scopes with fewer actual rows_read on a warm hit', async t => {
  const runtime = new Miniflare(convertV4MiniflareOptions({ host: '127.0.0.1', port: 0, cf: false, telemetry: { enabled: false },
    log: new Log(LogLevel.NONE), logRequests: false, workers: [{ name: 'fictional-scope-cache', compatibilityDate: '2026-10-12',
      modules: [{ type: 'ESModule', path: 'worker.mjs', contents: 'export default { fetch() { return new Response("Fictional local D1 test"); } };' }],
      d1Databases: { DB: 'fictional-scope-cache-d1' }, outboundService: () => { throw Error('No outbound requests in scope-cache test'); } }] }));
  t.after(() => runtime.dispose());
  const db = await runtime.getD1Database('DB');
  await db.batch(schemaStatements(modelSchemaSQL()).map(sql => db.prepare(sql)));
  const model = fictionalModel(); model.loginIdentities = [{ id: 'identity-A', memberId: 'A', provider: 'firebase', active: true, ...claims('A') }];
  model.billingPeriods = Array.from({ length: 80 }, (_, index) => ({ id: `fictional-period-${index}`, month: '2024-01', start: '2024-01-01', end: '2024-01-31', order: index, status: 'open', checklist: [] }));
  const repository = createBillingV3Repository(db); await repository.importModel(model);
  const session = await repository.identity(claims('A'));
  const cold = await repository.readScope(session, periods, { cache: true }), warm = await repository.readScope(session, periods, { cache: true });
  assert.deepEqual(warm.state, cold.state);
  assert.ok(Number.isSafeInteger(cold.metrics.rowsRead) && cold.metrics.rowsRead >= 80, JSON.stringify(cold.metrics));
  assert.ok(warm.metrics.rowsRead < cold.metrics.rowsRead, JSON.stringify({ cold: cold.metrics, warm: warm.metrics }));
  assert.equal(warm.metrics.rowsWritten, 0);
  t.diagnostic(JSON.stringify({ localD1RowsRead: { cold: cold.metrics.rowsRead, warm: warm.metrics.rowsRead }, rowsReturned: warm.state.billingPeriods.length, rowsWritten: warm.metrics.rowsWritten }));
});
