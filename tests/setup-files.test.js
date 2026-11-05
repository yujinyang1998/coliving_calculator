import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import * as util from 'node:util';
import { readSetupEnv, saveSetupEnv, readSetupFirebase, saveSetupFirebase } from '../tools/setup-files.js';

const emailKey = 'COLIVING_STAGING_OWNER_EMAIL';
const passwordKey = 'COLIVING_STAGING_OWNER_PASSWORD';
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'coliving-setup-files-'));
  t.after(() => { assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep + 'coliving-setup-files-')); rmSync(root, { recursive: true, force: true }); });
  const write = (name, value) => { const file = join(root, name); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, value); return file; };
  return { root, write };
}

test('empty setup reads and empty updates do not create files and use only the agreed paths', async t => {
  const f = fixture(t);
  assert.deepEqual(readSetupEnv(f.root), { source: '', values: {} });
  assert.equal(readSetupFirebase(f.root, 'staging'), null);
  await saveSetupEnv(f.root, {});
  assert.deepEqual(readdirSync(f.root), []);
  assert.throws(() => readSetupFirebase(f.root, '../outside'), /staging or production/);
});

test('guided env writes round trip special characters without interpreting them as shell code', async t => {
  const f = fixture(t);
  for (const value of ['word', 'with spaces', '  leading and trailing  ', '#hash=equal', String.raw`literal\backslash\n`, '$dollar`backtick', "single'quote", 'double"quote', 'single\'and"double#hash', 'line one\nline two', '密碼🙂']) {
    await saveSetupEnv(f.root, { [emailKey]: 'owner@example.invalid', [passwordKey]: value });
    const { source, values } = readSetupEnv(f.root);
    assert.equal(values[emailKey], 'owner@example.invalid');
    assert.equal(values[passwordKey], value);
    assert.equal(util.parseEnv(source)[passwordKey], value);
  }
});

test('a Windows replacement failure keeps original env bytes and removes its temporary file', { skip: process.platform !== 'win32' }, async t => {
  const f = fixture(t), original = 'KEEP=original\n';
  const file = f.write('.env', original); chmodSync(file, 0o444);
  try {
    await assert.rejects(saveSetupEnv(f.root, { [passwordKey]: 'replacement' }), /could not be saved/);
    assert.equal(readFileSync(file, 'utf8'), original);
    assert.deepEqual(readdirSync(f.root), ['.env']);
  } finally { chmodSync(file, 0o600); }
});

test('POSIX setup files and private directories exclude group and other access', { skip: process.platform === 'win32' }, async t => {
  const f = fixture(t);
  await saveSetupEnv(f.root, { [passwordKey]: 'synthetic-password' });
  await saveSetupFirebase(f.root, 'staging', { projectId: 'synthetic-staging' });
  for (const file of ['.env', '.private', '.private/firebase', '.private/firebase/firebase-staging.json']) {
    assert.equal(statSync(join(f.root, file)).mode & 0o077, 0, file + ' must remain private to its owner');
  }
});

test('updating one account preserves unrelated comments, multiline values and other account entries', async t => {
  const f = fixture(t);
  const source = '# Keep this header\r\nOTHER="line one\r\nCOLIVING_STAGING_OWNER_EMAIL=part of OTHER\r\nline three" # keep multiline comment\r\nexport COLIVING_STAGING_OWNER_EMAIL = old@example.invalid # account label\r\nCOLIVING_PRODUCTION_OWNER_PASSWORD="untouched#password"\r\n# Keep this footer\r\n';
  f.write('.env', source);
  await saveSetupEnv(f.root, { [emailKey]: 'new@example.invalid', [passwordKey]: 'new#password' });
  const next = readSetupEnv(f.root);
  assert.equal(next.values.OTHER, util.parseEnv(source).OTHER);
  assert.equal(next.values[emailKey], 'new@example.invalid');
  assert.equal(next.values.COLIVING_PRODUCTION_OWNER_PASSWORD, 'untouched#password');
  assert.ok(next.source.includes('# Keep this header\r\n'));
  assert.ok(next.source.includes('" # keep multiline comment\r\n'));
  assert.ok(next.source.includes('# account label\r\n'));
  assert.ok(next.source.includes('# Keep this footer\r\n'));
});

test('a managed multiline entry is replaced as one block while duplicate assignments stay consistent', async t => {
  const f = fixture(t);
  f.write('.env', `${passwordKey}="old\nmultiline" # password label\nKEEP=one\n${passwordKey}=duplicate\n`);
  await saveSetupEnv(f.root, { [passwordKey]: 'replacement' });
  const next = readSetupEnv(f.root);
  assert.equal(next.values[passwordKey], 'replacement');
  assert.equal(next.values.KEEP, 'one');
  assert.ok(!next.source.includes('multiline'));
  assert.ok(next.source.includes('# password label'));
});

test('unsupported keys and values fail without changing any existing file or exposing their contents', async t => {
  const f = fixture(t), original = 'KEEP=original\n'; f.write('.env', original);
  const impossible = 'secret' + String.fromCharCode(34, 39, 96) + '#with-all-quotes';
  for (const updates of [{ NOT_MANAGED: 'private-value' }, { [passwordKey]: '' }, { [passwordKey]: impossible }, { [passwordKey]: 'secret\0value' }]) {
    await assert.rejects(saveSetupEnv(f.root, updates), error => !error.message.includes('secret') && !error.message.includes('private-value'));
    assert.equal(readFileSync(join(f.root, '.env'), 'utf8'), original);
    assert.deepEqual(readdirSync(f.root), ['.env']);
  }
});

test('Firebase files are saved independently under their existing private paths', async t => {
  const f = fixture(t), staging = { projectId: 'synthetic-staging', apiKey: 'synthetic-configuration' }, production = { projectId: 'synthetic-production' };
  await saveSetupFirebase(f.root, 'staging', staging);
  await saveSetupFirebase(f.root, 'production', production);
  assert.deepEqual(readSetupFirebase(f.root, 'staging'), staging);
  assert.deepEqual(readSetupFirebase(f.root, 'production'), production);
  const original = readFileSync(join(f.root, '.private/firebase/firebase-staging.json'), 'utf8');
  const circular = {}; circular.circular = circular;
  await assert.rejects(saveSetupFirebase(f.root, 'staging', circular), /could not be saved/);
  assert.equal(readFileSync(join(f.root, '.private/firebase/firebase-staging.json'), 'utf8'), original);
  assert.deepEqual(readdirSync(join(f.root, '.private/firebase')).sort(), ['firebase-production.json', 'firebase-staging.json']);
});

test('linked private directories and env files cannot redirect reads or writes outside the workspace', async t => {
  const f = fixture(t), outside = fixture(t);
  outside.write('sentinel', 'unchanged');
  symlinkSync(outside.root, join(f.root, '.private'), 'junction');
  assert.throws(() => readSetupFirebase(f.root, 'staging'), /linked/);
  await assert.rejects(saveSetupFirebase(f.root, 'staging', { safe: true }), /linked/);
  assert.deepEqual(readdirSync(outside.root), ['sentinel']);
  const another = fixture(t), target = outside.write('outside.env', 'PRIVATE=unchanged\n');
  try { symlinkSync(target, join(another.root, '.env'), 'file'); }
  catch (error) { if (error.code === 'EPERM') return; throw error; }
  assert.throws(() => readSetupEnv(another.root), /linked/);
  await assert.rejects(saveSetupEnv(another.root, { [passwordKey]: 'replacement' }), /linked/);
  assert.equal(readFileSync(target, 'utf8'), 'PRIVATE=unchanged\n');
});
