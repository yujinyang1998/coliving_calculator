import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { fileURLToPath } from 'node:url';
import { MAINTENANCE_TARGETS, assertMaintenanceTarget, privateOutput, operatorToken,
  readRemoteInspection, createV3Backup, restoreBackupInMemory } from './billing-v3-maintenance.js';

/** Explicit owner-only current-v3 capture. Credentials and tokens stay in memory. */
export async function captureCurrentV3({ environment, output, root = process.cwd(), env = process.env,
  readText = path => readFile(path, 'utf8'), fetchImpl = fetch, token = operatorToken,
  inspect = readRemoteInspection } = {}) {
  const expected = MAINTENANCE_TARGETS[environment];
  if (!expected) throw new Error('Choose production or v3-staging explicitly.');
  const directory = privateOutput(output, root);
  const target = assertMaintenanceTarget(environment, JSON.parse(await readText(resolve(root, expected.config))), env);
  const firebase = JSON.parse(await readText(resolve(root, env.COLIVING_FIREBASE_CONFIG || `.private/firebase/firebase-${environment === 'production' ? 'production' : 'staging'}.json`)));
  if (firebase.projectId !== target.firebaseProjectId || firebase.appOrigin !== target.origin
    || firebase.authDomain !== `${target.firebaseProjectId}.firebaseapp.com` || typeof firebase.apiKey !== 'string') throw new Error('Firebase configuration does not match the selected target.');
  const secrets = { ...parseEnv(await readText(resolve(root, '.env'))), ...env };
  const prefix = environment === 'production' ? 'COLIVING_PRODUCTION_OWNER' : 'COLIVING_STAGING_OWNER';
  const email = secrets[`${prefix}_EMAIL`], password = secrets[`${prefix}_PASSWORD`];
  if (!email || !password) throw new Error('The selected approved owner credentials are unavailable.');
  await mkdir(directory);
  async function auth(action, body) {
    let response;
    try {
      response = await fetchImpl(`https://identitytoolkit.googleapis.com/v1/accounts:${action}?key=${encodeURIComponent(firebase.apiKey)}`, {
        method: 'POST', redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(30000),
        headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      if (!response.ok) throw new Error();
      return await response.json();
    } catch { throw new Error('Selected owner Firebase authentication failed; private response suppressed.'); }
    finally { await response?.body?.cancel().catch(() => {}); }
  }
  const signed = await auth('signInWithPassword', { email, password, returnSecureToken: true });
  let claims;
  try { claims = JSON.parse(Buffer.from(signed.idToken.split('.')[1], 'base64url').toString('utf8')); } catch { throw new Error('Invalid owner identity response.'); }
  if (claims.iss !== `https://securetoken.google.com/${target.firebaseProjectId}` || claims.aud !== target.firebaseProjectId
    || claims.sub !== signed.localId || claims.email_verified !== true || claims.email?.toLowerCase() !== email.toLowerCase()
    || !Number.isFinite(claims.exp) || claims.exp * 1000 <= Date.now() + 30000) throw new Error('Verified current owner identity required.');
  const current = await auth('lookup', { idToken: signed.idToken }), user = current.users?.[0];
  if (current.users?.length !== 1 || user.localId !== signed.localId || user.emailVerified !== true || user.disabled === true
    || user.email?.toLowerCase() !== email.toLowerCase()) throw new Error('An active verified owner account is required.');
  let response, ownerBackup;
  try {
    response = await fetchImpl(`${target.origin}/api/backup`, { redirect: 'error', credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(30000),
      headers: { authorization: `Bearer ${signed.idToken}`, Origin: target.origin, 'X-Coliving-Request': '1' } });
    if (response.status !== 200) throw new Error();
    ownerBackup = await response.json();
  } catch { throw new Error('Authenticated current owner backup failed; private response suppressed.'); }
  finally { await response?.body?.cancel().catch(() => {}); }
  const bearer = await token({ root, env }), backup = createV3Backup(await inspect(target, bearer), target, ownerBackup);
  const proof = restoreBackupInMemory(backup);
  for (const [name, value] of [['owner-api.json', ownerBackup], ['backup.json', backup], ['sqlite-recovery.json', proof]]) {
    await writeFile(resolve(directory, name), JSON.stringify(value, null, 2), { flag: 'wx', mode: 0o600 });
  }
  return { captured: true, environment, revision: backup.revision, checksum: backup.integrity.payload,
    ownerFile: resolve(directory, 'owner-api.json'), backupFile: resolve(directory, 'backup.json'), recovery: proof };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 4) throw new Error('Usage: capture-current-v3.js production|v3-staging .private/NEW-DIRECTORY');
    console.log(JSON.stringify(await captureCurrentV3({ environment: process.argv[2], output: process.argv[3] })));
  } catch (error) { console.error(error instanceof SyntaxError ? 'Private configuration/input is invalid JSON.' : error.message); process.exitCode = 1; }
}
