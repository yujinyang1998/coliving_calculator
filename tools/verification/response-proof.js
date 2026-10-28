// Promoted from frozen study13 body-proof.mjs; source SHA-256
// ce39663a4379faceb0e43f869e49e9be8ed165dbc94089c225cdb5cc25b82ecf.
// Private verification only. Raw bodies, URLs, actor identities and state stay in memory.
import { createHash } from 'node:crypto';
import { COLLECTIONS } from '../../packages/billing-v3/storage-schema.js';

export const MAX_BODY_BYTES = 8 * 1024 * 1024;
export const MAX_BACKUP_BYTES = 16 * 1024 * 1024;
export const bodyLimitForPath = (path, method = 'GET') => path === '/api/backup' && method === 'GET' ? MAX_BACKUP_BYTES : MAX_BODY_BYTES;
const bodyLimit = value => { if (![MAX_BODY_BYTES, MAX_BACKUP_BYTES].includes(value)) throw Error('Declared8/16MiB body bound required.'); return value; };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const records = value => Array.isArray(value) && value.every(object);
const identified = value => records(value) && value.every(row => typeof row.id === 'string' && row.id.length > 0);
const stable = value => Array.isArray(value) ? value.map(stable) : object(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])) : value;
const digest = value => createHash('sha256').update(value).digest('hex');
const revision = value => Number.isSafeInteger(value) && value >= 0;
const household = value => object(value) && typeof value.id === 'string' && value.id.length > 0 && revision(value.revision);
const requireShape = condition => { if (!condition) throw Object.assign(Error('Current route body validation failed.'), { code: 'BODY_SHAPE' }); };

export function parseBodyBytes(input, { maxBytes = MAX_BODY_BYTES } = {}) {
  bodyLimit(maxBytes);
  const bytes = Buffer.from(input);
  if (bytes.length === 0 || bytes.length > maxBytes) throw Object.assign(Error('Body size outside verification bound.'), { code: 'BODY_SIZE' });
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw Object.assign(Error('Body is not strict UTF-8.'), { code: 'BODY_UTF8' }); }
  let data;
  try { data = JSON.parse(text); }
  catch { throw Object.assign(Error('Body is not JSON.'), { code: 'BODY_JSON' }); }
  return { data, bytes: bytes.length, bodySha256: digest(bytes) };
}

export async function readBoundedBytes(response, { maxBytes = MAX_BODY_BYTES } = {}) {
  bodyLimit(maxBytes);
  if (!response.body?.getReader) throw Object.assign(Error('Readable body required.'), { code: 'BODY_STREAM' });
  const reader = response.body.getReader(), parts = []; let length = 0;
  try {
    for (;;) {
      const part = await reader.read(); if (part.done) break;
      length += part.value.byteLength;
      if (length > maxBytes) {
        // A cloned tee's cancellation promise can wait for the untouched caller
        // branch. Request cancellation without delaying this bounded observer.
        void reader.cancel().catch(() => {});
        throw Object.assign(Error('Body size outside verification bound.'), { code: 'BODY_SIZE' });
      }
      parts.push(Buffer.from(part.value));
    }
    return Buffer.concat(parts, length);
  } finally { reader.releaseLock(); }
}

function periodShape(data, allowMissingPeriod = false) {
  requireShape(object(data) && (allowMissingPeriod && data.period === undefined || object(data.period)));
  for (const key of ['bills', 'invoices', 'attendance', 'payments', 'settlements']) requireShape(identified(data[key]));
  requireShape(records(data.calculations) && (data.historicalBreakdown === null || object(data.historicalBreakdown)));
}
function pageShape(section, data) {
  requireShape(object(data));
  if (section === 'home') requireShape((data.period === null || object(data.period)) && revision(data.chargeCount) && revision(data.invoiceCount) && (data.historicalBreakdown === null || object(data.historicalBreakdown)));
  else if (section === 'bills') periodShape(data, true);
  else if (section === 'attendance') requireShape(identified(data.attendance) && identified(data.historicalCounts));
  else if (section === 'balances') requireShape(identified(data.obligations) && identified(data.payments));
  else if (section === 'notifications') requireShape(identified(data.notifications));
  else requireShape(section === 'household');
}
function attendanceTarget(rows, target, actor, role) {
  const memberId = target.searchParams.get('memberId') || actor, start = target.searchParams.get('start'), end = target.searchParams.get('end');
  const day = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
  requireShape(day(start) && day(end) && start <= end && (role === 'owner' || memberId === actor));
  requireShape(rows.every(row => row.memberId === memberId && (row.mode === 'calendar' ? day(row.date) && row.date >= start && row.date <= end
    : row.mode === 'count' && day(row.start) && day(row.end) && row.start <= end && row.end >= start)));
}
function periodTarget(data, target) {
  if (target.searchParams.has('periodId')) requireShape(data.period.id === target.searchParams.get('periodId'));
  else if (target.searchParams.has('billId')) requireShape(data.bills.some(row => row.id === target.searchParams.get('billId')));
  else if (target.searchParams.has('invoiceId')) requireShape(data.invoices.some(row => row.id === target.searchParams.get('invoiceId')));
  else requireShape(false);
}

export function createBodyVerifier() {
  const projections = new Map(), identities = new Map();
  return function verify(input, { url, method = 'GET', role = 'unknown' }) {
    const target = new URL(url);
    requireShape(target.origin === 'https://coliving-calculator-v3-staging.yujinyang1998.workers.dev' && !target.username && !target.password);
    const maxBytes = bodyLimitForPath(target.pathname, method), parsed = parseBodyBytes(input, { maxBytes }), value = parsed.data;
    let actor, currentRevision, effectiveRole = role, projection = value, actorSource;
    if (target.pathname === '/api/backup') {
      requireShape(method === 'GET' && value?.formatVersion === 3 && value.source === 'shared-d1' && value.state?.modelVersion === 3 && household(value.state.household));
      requireShape(typeof value.savedAt === 'string' && Number.isFinite(Date.parse(value.savedAt)) && new Date(value.savedAt).toISOString() === value.savedAt);
      for (const key of COLLECTIONS) requireShape(identified(value.state[key]));
      actor = value.state.household.primaryOwnerId; effectiveRole = 'owner'; actorSource = 'backup-primary-owner-record';
      requireShape(typeof actor === 'string' && (role === 'unknown' || role === 'owner'));
      requireShape(value.state.members.some(row => row.id === actor && row.role === 'owner' && row.active === true));
      currentRevision = value.state.household.revision;
      const { savedAt, ...envelope } = value; projection = envelope;
    } else {
      const route = target.pathname.match(/^\/api\/v3\/(session|startup|periods|period|attendance|balances|notifications|preview|commands)$/)?.[1];
      requireShape(route && value?.apiVersion === 3 && value.environment === 'staging' && value.scope === (route === 'commands' ? 'command' : route));
      requireShape(typeof value.actor === 'string' && value.actor.length > 0 && household(value.household) && identified(value.members) && object(value.data));
      const member = value.members.find(row => row.id === value.actor);
      requireShape(member?.active === true && ['owner', 'resident'].includes(member.role) && (role === 'unknown' || role === member.role));
      actor = value.actor; effectiveRole = member.role; currentRevision = value.household.revision; actorSource = 'response-actor-record';
      const identityKey = `${effectiveRole}\0${value.household.id}`;
      requireShape(!identities.has(identityKey) || identities.get(identityKey) === actor); identities.set(identityKey, actor);
      if (['preview', 'commands'].includes(route)) requireShape(method === 'POST'); else requireShape(method === 'GET');
      if (route === 'startup') {
        const section = target.searchParams.get('section') || 'home';
        requireShape(value.data.section === section && identified(value.data.billingPeriods)
          && (typeof value.data.selectedPeriodId === 'string' || value.data.selectedPeriodId === null && value.data.billingPeriods.length === 0));
        requireShape(!value.data.selectedPeriodId || value.data.billingPeriods.some(row => row.id === value.data.selectedPeriodId));
        pageShape(section, value.data.page);
        if (['home', 'bills'].includes(section)) {
          if (value.data.selectedPeriodId) requireShape(value.data.page.period?.id === value.data.selectedPeriodId);
          else requireShape(value.data.billingPeriods.length === 0 && (section === 'home' ? value.data.page.period === null : value.data.page.period === undefined));
        }
        if (section === 'bills' && (target.searchParams.has('billId') || target.searchParams.has('invoiceId'))) periodTarget(value.data.page, target);
        if (section === 'attendance') attendanceTarget(value.data.page.attendance, target, actor, effectiveRole);
      } else if (route === 'periods') requireShape(identified(value.data.billingPeriods));
      else if (route === 'period') {
        periodShape(value.data);
        periodTarget(value.data, target);
      } else if (route === 'attendance') { requireShape(identified(value.data.attendance)); attendanceTarget(value.data.attendance, target, actor, effectiveRole); }
      else if (route === 'balances') for (const key of ['obligations', 'payments', 'paymentAllocations', 'settlements']) requireShape(identified(value.data[key]));
      else if (route === 'notifications') requireShape(identified(value.data.notifications));
      else if (route === 'preview') requireShape(object(value.data.review));
      else if (route === 'commands') requireShape(object(value.data.result) && object(value.receipt) && typeof value.receipt.id === 'string' && revision(value.receipt.revision));
    }
    const projectionSha256 = digest(JSON.stringify(stable(projection)));
    const key = `${method}\0${target.href}\0${effectiveRole}\0${actor}\0${currentRevision}`;
    const previous = method === 'GET' ? projections.get(key) : undefined;
    requireShape(previous === undefined || previous === projectionSha256);
    if (method === 'GET') projections.set(key, projectionSha256);
    return { formatVersion: 1, bytes: parsed.bytes, maxAcceptedBytes: maxBytes, bodySha256: parsed.bodySha256, strictUtf8: true, jsonParsed: true, routeShapeValidated: true,
      actorShapeValidated: true, actorSource, requestedRoleMatched: role === 'unknown' ? null : true,
      projectionSha256, revision: currentRevision, stableGet: method === 'GET', stableBaseline: method === 'GET' && previous === undefined,
      stableCompared: method === 'GET' && previous !== undefined, stableMatched: method === 'GET' && previous !== undefined ? true : null };
  };
}

export const bodyFailureCode = error => ['BODY_SIZE', 'BODY_UTF8', 'BODY_JSON', 'BODY_SHAPE', 'BODY_STREAM'].includes(error?.code) ? error.code : 'BODY_UNAVAILABLE';
