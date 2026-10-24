import { ApiError } from './errors.js';
import { verifyAccess } from './access.js';
import { sessionProjection } from './projection.js';
import { createD1Repository } from '../../packages/persistence-d1/repository.js';
import { TRACE_HEADER, safeTraceId } from './telemetry.js';

const MAX_COMMAND_BYTES = 128000;
const commandTypes = new Set(['editBill', 'attendance', 'submitAttendanceForBills', 'setPolicy', 'addBill', 'createInvoice', 'changeInvoiceMonth',
  'recordPayment', 'recordInvoicePayment', 'correctPayment', 'finalize', 'finalizeBills', 'submitReimbursement', 'confirmReimbursement',
  'cancelReimbursement', 'rejectReimbursement', 'reverseReimbursement', 'memberRole', 'transferPrimary', 'addResident', 'updateImportedCharge',
  'correctImportedAttendance', 'reviewImportedInvoice', 'applyImportedRoomSplits', 'finalizeImportedInvoices', 'recordImportedPayment',
  'recordHistoricalReconciliation', 'reverseHistoricalReconciliation', 'reverseImportedPayment']);
const json = (value, status = 200, extra = {}) => Response.json(value, { status,
  headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', ...extra } });
// Server configuration identifies the isolated test copy; the same built
// webpage can be deployed without trusting a query parameter or hostname.
const projectedSession = (state, actor, env) => ({ ...sessionProjection(state, actor), ...(env.APP_ENV === 'staging' ? { environment: 'staging' } : {}) });
function sameOriginAction(request, env) {
  const origin = new URL(request.url).origin, supplied = request.headers.get('Origin');
  if (env.APP_ORIGIN && env.APP_ORIGIN !== origin || supplied && supplied !== origin
    || ['cross-site', 'same-site'].includes(request.headers.get('Sec-Fetch-Site'))
    || request.headers.get('X-Coliving-Request') !== '1') throw new ApiError('Open this action from the household webpage.', 403, 'CSRF');
  if (request.method !== 'GET' && supplied !== origin) throw new ApiError('The request origin could not be verified.', 403, 'CSRF');
}
async function readCommand(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type') || '') || request.headers.get('Content-Encoding')) throw new ApiError('Send an uncompressed JSON command.', 415, 'CONTENT_TYPE');
  const declared = request.headers.get('Content-Length');
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > MAX_COMMAND_BYTES)) throw new ApiError('This submission is too large.', 413, 'SIZE_LIMIT');
  if (!request.body) throw new ApiError('A command is required.', 400, 'JSON');
  const reader = request.body.getReader(), chunks = []; let size = 0;
  while (true) {
    const { done, value } = await reader.read(); if (done) break;
    size += value.byteLength;
    if (size > MAX_COMMAND_BYTES) { await reader.cancel(); throw new ApiError('This submission is too large.', 413, 'SIZE_LIMIT'); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  let command;
  try { command = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { throw new ApiError('This submission is not valid JSON.', 400, 'JSON'); }
  if (!command || typeof command !== 'object' || Array.isArray(command) || !commandTypes.has(command.type)
    || ['actor', 'actorId', 'session', 'state', 'dataset', 'source', 'members', '__proto__', 'constructor', 'prototype'].some(key => Object.hasOwn(command, key))) {
    throw new ApiError('This command is not available through shared storage.', 403, 'COMMAND_NOT_ALLOWED');
  }
  if (typeof command.commandId !== 'string' || !/^[\w-]{1,64}$/.test(command.commandId)
    || !Number.isSafeInteger(command.expectedRevision) || command.expectedRevision < 0
    || typeof command.householdId !== 'string' || !/^[\w-]{1,64}$/.test(command.householdId)) throw new ApiError('A stable submission ID and reviewed household revision are required.', 422, 'VALIDATION');
  return command;
}

// Dependency injection is for in-process tests only. The deployed default
// worker always verifies Access JWTs and uses its bound D1 database.
export function createWorker({ verifyIdentity = verifyAccess, repository = createD1Repository } = {}) {
  return { async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path === '/api/health' && request.method === 'GET') {
      try {
        const row = await env.DB.prepare('SELECT version FROM schema_metadata WHERE id = 1').first();
        return row?.version === 2 ? json({ status: 'ok' }, 200) : json({ status: 'unavailable' }, 503);
      } catch {
        return json({ status: 'unavailable' }, 503);
      }
    }
    if (path === '/api' || path.startsWith('/api/')) {
      try {
        const claims = await verifyIdentity(request, env);
        if (request.method === 'OPTIONS') throw new ApiError('Cross-origin API access is not supported.', 403, 'CSRF');
        if (request.method !== 'GET' || path === '/api/backup') sameOriginAction(request, env);
        const repo = repository(env.DB), session = await repo.identity(claims);
        if (['/api/session', '/api/household'].includes(path) && request.method === 'GET') return json(projectedSession(await repo.readForProjection(session), session.actor, env));
        if (path === '/api/commands' && request.method === 'POST') {
          // This header is a consistency check, never an identity credential.
          // The verified Access identity above remains the only authority.
          if (request.headers.get('X-Coliving-Actor') !== session.actor) throw new ApiError('Your signed-in account changed. Reload the household before reviewing and submitting this action. Your unfinished forms are kept for their original account.', 409, 'SESSION_CHANGED');
          const command = await readCommand(request);
          if (command.householdId !== session.householdId) throw new ApiError('Forbidden: household mismatch', 403, 'FORBIDDEN');
          // readCommand already restricted type to the finite command allowlist.
          // Correlate an action without ever logging its fields or identity.
          const traceId = safeTraceId(request.headers.get(TRACE_HEADER));
          if (traceId) console.info(JSON.stringify({ event: 'household-api-action', traceId, action: command.type }));
          return json(projectedSession(await repo.commit(session, command), session.actor, env));
        }
        if (path === '/api/backup' && request.method === 'GET') {
          const state = await repo.load(session);
          if (!state.members.some(member => member.id === session.actor && member.active && member.role === 'owner')) throw new ApiError('Only household owners may export a full backup.', 403, 'FORBIDDEN');
          return json({ formatVersion: 1, source: 'shared-d1', savedAt: new Date().toISOString(), state }, 200,
            { 'Content-Disposition': 'attachment; filename="household-backup.json"' });
        }
        return json({ error: 'Not found', code: 'NOT_FOUND' }, 404);
      } catch (error) {
        if (error instanceof ApiError) return json({ error: error.message, code: error.code }, error.status);
        return json({ error: 'The shared household is temporarily unavailable. Your browser drafts are unchanged.', code: 'UNAVAILABLE' }, 503);
      }
    }
    return env.ASSETS ? env.ASSETS.fetch(request) : json({ error: 'Not found' }, 404);
  } };
}
export default createWorker();
