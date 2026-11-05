import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { validateStagingConfig, validateProductionV3Config } from './deploy.js';
import { MAINTENANCE_TARGETS } from './migration/billing-v3-operator.js';

export class SetupCloudError extends Error {
  constructor(code, message) { super(message); this.name = 'SetupCloudError'; this.code = code; }
}

const stop = (code, message) => { throw new SetupCloudError(code, message); };
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const appPattern = /^1:\d+:web:[a-zA-Z0-9]+$/;
const apiKeyPattern = /^[A-Za-z0-9_-]{20,128}$/;
const targetError = () => stop('PINNED_TARGET_REQUIRED', 'Setup only accepts the pinned staging and production targets.');

function assertTarget(target) {
  const pinned = MAINTENANCE_TARGETS[target?.environment === 'staging' ? 'v3-staging' : target?.environment];
  if (!pinned || !['staging', 'production'].includes(target?.environment)
    || target.projectId !== pinned.firebaseProjectId || target.origin !== pinned.origin
    || target.accountId !== pinned.accountId || target.worker !== pinned.worker
    || target.databaseId !== pinned.databaseId || target.databaseName !== pinned.databaseName) targetError();
  return pinned;
}

/** Uses only committed configuration; no credential file or provider is read. */
export function readSetupTargets(root, env = {}) {
  let staging, production;
  try {
    staging = JSON.parse(readFileSync(resolve(root, 'wrangler.billing-v3-staging.jsonc'), 'utf8'));
    production = JSON.parse(readFileSync(resolve(root, 'wrangler.billing-v3-production.jsonc'), 'utf8'));
    const withPlaceholder = config => ({ ...config, vars: { ...config.vars, FIREBASE_API_KEY: 'setup-validation-placeholder' } });
    validateStagingConfig(withPlaceholder(staging), production, env);
    validateProductionV3Config(withPlaceholder(production), env);
  } catch { targetError(); }
  return [['staging', staging, MAINTENANCE_TARGETS['v3-staging']], ['production', production, MAINTENANCE_TARGETS.production]]
    .map(([environment, config, pinned]) => ({ environment, projectId: pinned.firebaseProjectId, origin: pinned.origin,
      accountId: pinned.accountId, worker: pinned.worker, databaseId: pinned.databaseId, databaseName: pinned.databaseName, config }));
}

/** Firebase's SDK object does not contain our website origin. Project and app
 * identity are checked independently of the CLI's --project argument. */
export function validateSetupFirebase(target, value) {
  assertTarget(target);
  if (!value || value.projectId !== target.projectId || typeof value.appId !== 'string' || !appPattern.test(value.appId)
    || typeof value.apiKey !== 'string' || !apiKeyPattern.test(value.apiKey) || value.authDomain !== target.projectId + '.firebaseapp.com'
    || value.appOrigin !== undefined && value.appOrigin !== target.origin) {
    stop('FIREBASE_CONFIG_MISMATCH', 'Firebase configuration must match the selected existing project and website.');
  }
  return { projectId: value.projectId, appId: value.appId, apiKey: value.apiKey, authDomain: value.authDomain, appOrigin: target.origin };
}

async function firebaseJson(run, args) {
  try {
    const result = await run('firebase', args);
    if (result?.status !== 0 || typeof result.stdout !== 'string' || Buffer.byteLength(result.stdout) > 4 * 1024 * 1024) throw Error();
    const parsed = JSON.parse(result.stdout);
    if (parsed.status !== 'success' || parsed.result === undefined) throw Error();
    return parsed.result;
  } catch (error) {
    if (error.code === 'SETUP_CANCELLED') throw error;
    stop('FIREBASE_DISCOVERY_UNAVAILABLE', 'Firebase configuration discovery is unavailable. Check Google access or import the existing configuration file.');
  }
}

/** run is the setup runner's bounded, secret-suppressing CLI adapter. Only
 * official read commands are used; no firebase init/create/use operation runs. */
export async function discoverSetupFirebase(target, { run, existing, choose } = {}) {
  assertTarget(target);
  const candidates = await firebaseJson(run, ['apps:list', 'WEB', '--project', target.projectId, '--json']);
  if (!Array.isArray(candidates) || !candidates.length || candidates.some(candidate => candidate?.projectId !== target.projectId
    || candidate.platform !== 'WEB' || !appPattern.test(candidate.appId || ''))
    || new Set(candidates.map(candidate => candidate.appId)).size !== candidates.length) {
    stop('FIREBASE_APP_REQUIRED', 'No valid existing Firebase web app could be selected. Check access or import its configuration.');
  }
  let appId = candidates.find(candidate => candidate.appId === existing?.appId)?.appId;
  if (!appId && candidates.length === 1) appId = candidates[0].appId;
  if (!appId && choose) appId = await choose(candidates.map(candidate => ({ appId: candidate.appId,
    displayName: String(candidate.displayName || '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').slice(0, 200), projectId: target.projectId })), target);
  if (!candidates.some(candidate => candidate.appId === appId)) {
    stop('FIREBASE_APP_CHOICE_REQUIRED', 'Choose one of the existing Firebase web apps before continuing.');
  }
  const result = await firebaseJson(run, ['apps:sdkconfig', 'WEB', appId, '--project', target.projectId, '--json']);
  if (result?.sdkConfig?.appId !== appId) stop('FIREBASE_CONFIG_MISMATCH', 'Firebase configuration must match the selected existing project and website.');
  return validateSetupFirebase(target, result.sdkConfig);
}

async function boundedJson(response) {
  if (!response?.body) throw Error();
  const reader = response.body.getReader(), chunks = [];
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > 8 * 1024 * 1024) throw Error();
      chunks.push(value);
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } finally { await reader.cancel().catch(() => {}); }
}

async function accountJson(fetchImpl, url, init) {
  try {
    const response = await fetchImpl(url, { redirect: 'manual', credentials: 'omit', signal: AbortSignal.timeout(15000), ...init });
    if (response.status !== 200) { await response.body?.cancel().catch(() => {}); throw Error(); }
    const value = await boundedJson(response);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error();
    return value;
  } catch {
    stop('ACCOUNT_VERIFICATION_FAILED', 'Account verification failed. Check the existing email/password, connection and application access.');
  }
}

/** Passwords and Firebase tokens remain in memory. The only application
 * request is GET /api/v3/session; no household backup or data write is made. */
export async function verifySetupAccount(target, firebase, credential, { expectedRole, fetchImpl = fetch, now = Date.now } = {}) {
  assertTarget(target);
  const config = validateSetupFirebase(target, firebase);
  if (!['owner', 'resident'].includes(expectedRole) || !emailPattern.test(credential?.email || '')
    || typeof credential?.password !== 'string' || !credential.password || credential.password.length > 10000) {
    stop('ACCOUNT_CREDENTIALS_REQUIRED', 'Provide the existing account email and password for the intended owner or resident role.');
  }
  const auth = (action, body) => accountJson(fetchImpl,
    `https://identitytoolkit.googleapis.com/v1/accounts:${action}?key=${encodeURIComponent(config.apiKey)}`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const signed = await auth('signInWithPassword', { email: credential.email, password: credential.password, returnSecureToken: true });
  let claims;
  try { claims = JSON.parse(Buffer.from(signed.idToken.split('.')[1], 'base64url').toString('utf8')); }
  catch { stop('ACCOUNT_VERIFICATION_FAILED', 'Firebase returned an invalid sign-in response.'); }
  const current = now(), timestamp = typeof current === 'number' ? current : Date.parse(current);
  if (!claims || typeof claims !== 'object' || claims.iss !== 'https://securetoken.google.com/' + target.projectId || claims.aud !== target.projectId
    || typeof signed.localId !== 'string' || !signed.localId || claims.sub !== signed.localId || claims.email_verified !== true
    || String(claims.email).toLowerCase() !== credential.email.toLowerCase() || !Number.isFinite(timestamp)
    || !Number.isSafeInteger(claims.exp) || claims.exp * 1000 <= timestamp + 60000) {
    stop('VERIFIED_ACCOUNT_REQUIRED', 'Use the verified existing account in the selected Firebase project.');
  }
  const lookup = await auth('lookup', { idToken: signed.idToken });
  const user = lookup.users?.[0];
  if (lookup.users?.length !== 1 || user.localId !== claims.sub || user.disabled === true || user.emailVerified !== true
    || String(user.email).toLowerCase() !== credential.email.toLowerCase()) {
    stop('VERIFIED_ACCOUNT_REQUIRED', 'Use the verified existing account in the selected Firebase project.');
  }
  const session = await accountJson(fetchImpl, target.origin + '/api/v3/session', { method: 'GET', cache: 'no-store',
    headers: { Authorization: 'Bearer ' + signed.idToken, Origin: target.origin, 'X-Coliving-Request': '1' } });
  const member = Array.isArray(session.members) ? session.members.find(row => row?.id === session.actor) : null;
  if (session.apiVersion !== 3 || session.environment !== target.environment || typeof session.actor !== 'string' || !session.actor
    || typeof session.household?.id !== 'string' || !session.household.id || !Number.isSafeInteger(session.household.revision)
    || session.household.revision < 0 || !member || member.active !== true
    || expectedRole === 'owner' && (member.role !== 'owner' || session.actor !== session.household.primaryOwnerId)
    || expectedRole === 'resident' && (member.role !== 'resident' || member.current !== true || session.actor === session.household.primaryOwnerId)) {
    stop('ACCOUNT_ROLE_REQUIRED', 'The account must have the intended active owner or resident role in the selected application.');
  }
  return { actor: session.actor, householdId: session.household.id, role: expectedRole, subject: claims.sub };
}

/** Verify cloud resource access without inspecting household rows or changing
 * resources. The caller obtains the token with the pinned Wrangler CLI. */
export async function verifySetupCloudflare(targets, { token, fetchImpl = fetch } = {}) {
  if (!Array.isArray(targets) || !targets.length) targetError();
  targets.forEach(assertTarget);
  if (typeof token !== 'string' || token.length < 10 || /\s/.test(token)) stop('CLOUDFLARE_ACCESS_REQUIRED', 'Cloudflare authorization is unavailable. Sign in with Wrangler.');
  try {
    for (const target of targets) {
      const prefix = `https://api.cloudflare.com/client/v4/accounts/${target.accountId}`;
      for (const path of [`/workers/scripts/${target.worker}/settings`, `/d1/database/${target.databaseId}`]) {
        const response = await fetchImpl(prefix + path, { method: 'GET', redirect: 'error', credentials: 'omit',
          signal: AbortSignal.timeout(30000), headers: { authorization: 'Bearer ' + token } });
        if (!response.ok) { await response.body?.cancel().catch(() => {}); throw Error(); }
        const body = await boundedJson(response);
        if (body?.success !== true || !body.result || typeof body.result !== 'object' || Array.isArray(body.result)) throw Error();
        if (path.startsWith('/d1/') && (body.result.uuid !== target.databaseId || body.result.name !== target.databaseName)) throw Error();
      }
    }
  } catch {
    stop('CLOUDFLARE_ACCESS_REQUIRED', 'Cloudflare access to the existing pinned Workers and databases could not be verified. Check the signed-in account and permissions.');
  }
  return true;
}
