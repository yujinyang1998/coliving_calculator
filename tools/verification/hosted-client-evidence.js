import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { resolve } from 'node:path';

const MAX_BYTES = 128 * 1024 * 1024, MAX_LINE_BYTES = 64 * 1024;
const routes = new Set(['/api', '/api/other', '/api/backup', '/api/v3/session', '/api/v3/startup', '/api/v3/periods',
  '/api/v3/period', '/api/v3/attendance', '/api/v3/balances', '/api/v3/notifications', '/api/v3/commands', '/api/v3/preview', '/api/v3/health']);
const uuid = value => typeof value === 'string' && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value);
const ray = value => typeof value === 'string' && /^[a-f\d]{16}(?:-[a-z]{3})?$/i.test(value);
const timestamp = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const failure = suffix => Object.assign(Error(`HOSTED_CLIENT_EVIDENCE_${suffix}`), { code: `HOSTED_CLIENT_EVIDENCE_${suffix}` });
const checkAbort = signal => { if (signal?.aborted) throw failure('CANCELLED'); };
const validStatus = value => Number.isInteger(value) && value >= 100 && value <= 599;

/** Read only exact, finalized current-run diagnostic files supplied by the coordinator.
 * Transport observations cannot substitute for a complete logical request. */
export async function readHostedClientEvidence(files, { maxEvents = 100000, maxBytes = 32 * 1024 * 1024, signal } = {}) {
  if (!Array.isArray(files) || !files.length || files.length > 16 || files.some(file => typeof file !== 'string' || !file || file.includes('\0'))
    || !Number.isSafeInteger(maxEvents) || maxEvents < 1 || maxEvents > 100000
    || !Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_BYTES) throw failure('INPUT_INVALID');
  const paths = files.map(file => resolve(file));
  if (new Set(paths).size !== paths.length) throw failure('INPUT_INVALID');
  const requests = new Map(); let bytes = 0, events = 0;
  function request(row, fileIndex) {
    if (row.kind !== 'request' || !uuid(row.id)) return;
    const id = row.id.toLowerCase();
    let value = requests.get(id);
    if (!value) { value = { id, fileIndex, starts: 0, terminals: 0, bad: false, headers: false }; requests.set(id, value); }
    if (value.fileIndex !== fileIndex || !['staging', 'production'].includes(row.target) || row.method !== 'GET'
      || !routes.has(row.route) || !timestamp(row.wallTime)) value.bad = true;
    for (const [key, field] of [['target', row.target], ['method', row.method], ['path', row.route]]) {
      if (value[key] !== undefined && value[key] !== field) value.bad = true;
      value[key] = field;
    }
    if (row.errorName !== undefined || row.errorCode !== undefined || row.causeCodes?.length || row.complete === false) value.bad = true;
    for (const [key, validate, normalize] of [
      ['status', validStatus, value => value], ['serverTrace', uuid, value => value.toLowerCase()],
      ['cfRay', ray, value => value.slice(0, 16).toLowerCase() + (value.length > 16 ? value.slice(16).toUpperCase() : '')],
    ]) {
      if (row[key] === undefined) continue;
      if (!validate(row[key])) { value.bad = true; continue; }
      const field = normalize(row[key]);
      if (value[key] !== undefined && value[key] !== field) value.bad = true;
      value[key] = field;
    }
    if (row.headersObserved === true) value.headers = true;
    if (row.stage === 'start') {
      if (++value.starts !== 1 || value.terminals) value.bad = true;
      value.startedAt = row.wallTime;
    } else {
      if (value.starts !== 1 || value.terminals) value.bad = true;
      if (row.stage === 'end' || row.stage === 'failure') {
        value.terminals++;
        value.endedAt = row.wallTime;
        if (row.stage !== 'end' || row.bodyComplete !== true || !validStatus(row.status)) value.bad = true;
      }
    }
  }
  for (const [fileIndex, file] of paths.entries()) {
    let handle, stream, readingFailed = false;
    try {
      checkAbort(signal);
      if ((await lstat(file)).isSymbolicLink()) throw failure('READ_FAILED');
      handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
      const before = await handle.stat();
      if (!before.isFile()) throw failure('READ_FAILED');
      if (before.size + bytes > maxBytes) throw failure('RESOURCE_LIMIT');
      let pending = Buffer.alloc(0), sequence = 0;
      stream = handle.createReadStream({ autoClose: false, highWaterMark: MAX_LINE_BYTES, signal });
      for await (const chunk of stream) {
        checkAbort(signal); bytes += chunk.length;
        if (bytes > maxBytes) throw failure('RESOURCE_LIMIT');
        const buffer = pending.length ? Buffer.concat([pending, chunk]) : chunk;
        let from = 0, end;
        while ((end = buffer.indexOf(10, from)) !== -1) {
          if (end - from > MAX_LINE_BYTES || ++events > maxEvents) throw failure('RESOURCE_LIMIT');
          let row;
          try { row = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(from, end))); }
          catch { throw failure('INPUT_INVALID'); }
          if (!row || typeof row !== 'object' || Array.isArray(row) || row.schemaVersion !== 1 || row.sequence !== ++sequence) throw failure('INPUT_INVALID');
          request(row, fileIndex); from = end + 1;
        }
        pending = buffer.subarray(from);
        if (pending.length > MAX_LINE_BYTES) throw failure('RESOURCE_LIMIT');
      }
      if (pending.length || !sequence) throw failure('INPUT_INVALID');
      const after = await handle.stat();
      if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) throw failure('INPUT_INVALID');
    } catch (error) {
      readingFailed = true;
      if (signal?.aborted) throw failure('CANCELLED');
      if (typeof error?.code === 'string' && /^HOSTED_CLIENT_EVIDENCE_(?:INPUT_INVALID|READ_FAILED|RESOURCE_LIMIT|CANCELLED)$/.test(error.code)) throw error;
      throw failure('READ_FAILED');
    } finally {
      stream?.destroy();
      if (handle) { try { await handle.close(); } catch { if (!readingFailed) throw failure('READ_FAILED'); } }
    }
  }
  checkAbort(signal);
  const result = new Map();
  for (const value of requests.values()) {
    if (value.bad || value.starts !== 1 || value.terminals !== 1 || !value.headers || !value.serverTrace || !value.cfRay
      || Date.parse(value.endedAt) < Date.parse(value.startedAt)) continue;
    const { id, target, method, path, status, serverTrace, cfRay, startedAt, endedAt } = value;
    result.set(id, { id, target, method, path, status, serverTrace, cfRay, startedAt, endedAt, complete: true });
  }
  return result;
}
