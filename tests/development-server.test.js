import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join, sep } from 'node:path';
import { request as httpRequest } from 'node:http';
import { createDevelopmentBackend, developmentOrigin } from '../tools/dev-backend.js';
import { resetDevelopment, developmentPaths, acquireDevelopmentLock } from '../tools/dev-server.js';
import { purgeRetiredBrowserData } from '../tools/dev-browser-cleanup.js';

async function temporary(t) {
  const directory = await mkdtemp(join(tmpdir(), 'coliving-local-test-'));
  const remove = async () => {
    assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + sep + 'coliving-local-test-'));
    await rm(directory, { recursive: true, force: true });
  };
  t?.after(remove);
  return directory;
}
function storage(initial) {
  const values = new Map(Object.entries(initial));
  return { get length() { return values.size; }, key: index => [...values.keys()][index],
    removeItem: key => values.delete(key), getItem: key => values.get(key) ?? null };
}

test('fictional dev uses the current D1 schema and real v3 authorization, retries and persistent saves', async t => {
  const directory = await temporary();
  let backend = await createDevelopmentBackend({ persistencePath: directory, port: 0 });
  t.after(async () => {
    await backend?.close();
    assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + sep + 'coliving-local-test-'));
    await rm(directory, { recursive: true, force: true });
  });
  const request = async (path, { method = 'GET', token, actor, fields, origin = developmentOrigin, host = new URL(developmentOrigin).host } = {}) => {
    return new Promise((accept, reject) => {
      const outgoing = httpRequest({ hostname: '127.0.0.1', port: backend.port, path, method, headers: { Host: host, Origin: origin,
        'X-Coliving-Request': '1', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(actor ? { 'X-Coliving-Actor': actor } : {}),
        ...(fields ? { 'Content-Type': 'application/json' } : {}) } }, response => {
        let body = ''; response.on('data', chunk => { body += chunk; });
        response.on('end', () => { try { accept({ status: response.statusCode, data: JSON.parse(body) }); } catch (error) { reject(error); } });
      });
      outgoing.on('error', reject); outgoing.end(fields ? JSON.stringify(fields) : undefined);
    });
  };
  const login = async actor => { const response = await request('/__dev/session', { method: 'POST', fields: { actor } }); assert.equal(response.status, 200); return response.data.token; };
  const owner = await login('A'), resident = await login('B'), other = await login('C');
  const session = await request('/api/v3/session', { token: owner });
  assert.equal(session.status, 200); assert.equal(session.data.environment, 'development');
  assert.equal(session.data.members.find(row => row.id === 'H').current, false);
  const householdId = session.data.household.id;
  const fields = { type: 'confirmAttendance', commandId: 'local-one-day', householdId, expectedRevision: session.data.household.revision,
    memberId: 'B', start: '2026-10-01', end: '2026-10-01', absentDates: ['2026-10-01'] };
  assert.equal((await request('/api/v3/commands', { method: 'POST', token: other, actor: 'C', fields })).status, 403);
  const saved = await request('/api/v3/commands', { method: 'POST', token: resident, actor: 'B', fields });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  const retry = await request('/api/v3/commands', { method: 'POST', token: resident, actor: 'B', fields });
  assert.equal(retry.status, 200); assert.deepEqual(retry.data.receipt, saved.data.receipt);
  assert.equal((await request('/api/v3/session', { token: 'local-forged-A' })).status, 401);
  assert.equal((await request('/__dev/session', { method: 'POST', fields: { actor: 'A' }, origin: 'https://unrelated.example' })).status, 403);
  assert.equal((await request('/api/v3/session', { token: owner, host: 'unrelated.example' })).status, 403);
  const names = (await backend.DB.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name").all()).results.map(row => row.name);
  assert.equal(names.filter(name => name.startsWith('bv3_')).length, 13);
  assert.deepEqual(names.filter(name => !name.startsWith('bv3_')), ['d1_migrations']);
  assert.equal((await backend.DB.prepare('SELECT COUNT(*) AS count FROM d1_migrations').first()).count, 4);
  assert.deepEqual((await backend.DB.prepare('PRAGMA foreign_key_check').all()).results, []);
  await backend.close(); backend = null;
  backend = await createDevelopmentBackend({ persistencePath: directory, port: 0 });
  assert.equal((await backend.DB.prepare('SELECT id FROM bv3_households').first()).id, householdId);
  assert.equal((await backend.DB.prepare("SELECT present FROM bv3_attendance WHERE id='calendar-B-2026-10-01'").first()).present, 0);
  assert.equal((await backend.DB.prepare("SELECT COUNT(*) AS count FROM bv3_command_history WHERE command_id='local-one-day'").first()).count, 1);
});

test('dev reset refuses an active server and deletes only its fixed fictional dataset', async t => {
  const root = await temporary(t), directory = join(root, '.wrangler');
  await mkdir(join(directory, 'local-billing-v3'), { recursive: true });
  await writeFile(join(directory, 'unrelated.txt'), 'preserved');
  await writeFile(join(directory, 'local-billing-v3.lock'), JSON.stringify({ pid: process.pid }));
  await assert.rejects(resetDevelopment(root), /Stop the local development server/);
  await rm(join(directory, 'local-billing-v3.lock'));
  await writeFile(join(directory, 'local-billing-v3', 'fictional.sqlite'), 'fictional');
  assert.equal(await resetDevelopment(root), join(directory, 'local-billing-v3'));
  await assert.rejects(readFile(join(directory, 'local-billing-v3', 'fictional.sqlite')), { code: 'ENOENT' });
  assert.equal(await readFile(join(directory, 'unrelated.txt'), 'utf8'), 'preserved');
});

test('concurrent stale-lock claimants and reset never remove the new running owner', async t => {
  const root = await temporary(t), paths = await developmentPaths(root);
  const deadPid = 2147483647;
  assert.throws(() => process.kill(deadPid, 0), { code: 'ESRCH' });
  await mkdir(paths.data, { recursive: true });
  await writeFile(join(paths.data, 'fictional.sqlite'), 'new running owner data');
  for (let round = 0; round < 12; round++) {
    await writeFile(paths.lock, JSON.stringify({ pid: deadPid }));
    const results = await Promise.allSettled(Array.from({ length: 6 }, () => acquireDevelopmentLock(paths)));
    const owners = results.filter(result => result.status === 'fulfilled');
    try {
      assert.equal(owners.length, 1, 'exactly one process may reclaim and replace the stale lock');
      const currentLock = await readFile(paths.lock, 'utf8');
      assert.equal(JSON.parse(currentLock).pid, process.pid);
      await assert.rejects(resetDevelopment(root), /Stop the local development server|operation is in progress/);
      assert.equal(await readFile(paths.lock, 'utf8'), currentLock, 'a reset cannot remove the new owner lock');
      assert.equal(await readFile(join(paths.data, 'fictional.sqlite'), 'utf8'), 'new running owner data');
    } finally { await Promise.all(owners.map(result => result.value())); }
  }
});

test('explicit retired browser cleanup preserves current v3 drafts and authentication', async () => {
  const removed = [], indexedDB = { deleteDatabase(name) { removed.push(name); const request = {}; queueMicrotask(() => request.onsuccess()); return request; } };
  const localStorage = storage({ 'coliving-billing-v3:production:home:A': 'current draft', 'firebase:authUser': 'current auth', 'coliving-preview-dataset': 'workbook' });
  const sessionStorage = storage({ 'coliving-unsubmitted-v1:shared:home:A': 'retired draft', 'other-app': 'unrelated' });
  const result = await purgeRetiredBrowserData({ indexedDB, localStorage, sessionStorage });
  assert.deepEqual(removed, ['coliving-monthly-preview', 'coliving-workbook-household']);
  assert.equal(result.databases.length, 2); assert.equal(result.keys.length, 2);
  assert.equal(localStorage.getItem('coliving-billing-v3:production:home:A'), 'current draft');
  assert.equal(localStorage.getItem('firebase:authUser'), 'current auth'); assert.equal(sessionStorage.getItem('other-app'), 'unrelated');
  assert.equal(sessionStorage.getItem('coliving-unsubmitted-v1:shared:home:A'), null);
});
