// Isolated UI verification host. Never imported by the Worker or web build.
// Roles are chosen only inside this loopback QA process; it does not validate
// Cloudflare Access. The production API integration tests cover authentication.
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createWorkbookHousehold } from '../../packages/application/workbook-history.js';
import { execute } from '../../packages/application/household.js';
import { prepareWorkbookState } from '../../apps/client/src/workbook-bootstrap.js';
import { sessionProjection } from '../../apps/api/projection.js';

const source = await fetch('http://127.0.0.1:5173/__local/household-history', { headers: { 'X-Local-Verification': '1' } });
if (!source.ok) throw Error('Verified private local source is required for the isolated shared UI journey.');
const dataset = await source.json();
const initialState = prepareWorkbookState(createWorkbookHousehold(dataset.profile), dataset);
let state = structuredClone(initialState);
let actor = state.primaryOwnerId, failure = '', lastCommand = null;
const root = path.resolve('apps/client/dist/build/h5');
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1:5184');
  const json = (value, status = 200) => { response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); response.end(JSON.stringify(value)); };
  const read = async () => { const chunks = []; for await (const chunk of request) chunks.push(chunk); return JSON.parse(Buffer.concat(chunks).toString() || '{}'); };
  try {
    if (url.pathname === '/__qa/control') {
      const options = await read();
      if (options.reset) { state = structuredClone(initialState); lastCommand = null; failure = ''; }
      if (options.role) actor = options.role === 'owner' ? state.primaryOwnerId : state.members.find(person => person.role === 'resident' && person.active).id;
      if (options.failure !== undefined) failure = options.failure;
      if (options.bump) state.revision++;
      return json({ revision: state.revision, billCount: state.bills.length, lastCommand, role: actor === state.primaryOwnerId ? 'owner' : 'resident' });
    }
    if (url.pathname === '/cdn-cgi/access/logout') {
      actor = null;
      response.writeHead(200, { 'Content-Type': 'text/html' }); response.end('<h1>Signed out</h1>'); return;
    }
    if (url.pathname.startsWith('/api/')) {
      if (!actor || failure === 'expired') return json({ error: 'Sign-in expired', code: 'UNAUTHENTICATED' }, 401);
      if (failure === 'forbidden') return json({ error: 'This account has no household access.', code: 'FORBIDDEN' }, 403);
      if (request.headers['x-coliving-request'] !== '1') return json({ error: 'Explicit shared request required', code: 'FORBIDDEN' }, 403);
      if (url.pathname === '/api/session') return json(sessionProjection(state, actor));
      if (url.pathname === '/api/commands') {
        if (request.headers['x-coliving-actor'] !== actor) return json({ error: 'Your signed-in account changed. Reload the household before reviewing this action. Your unfinished forms are kept for their original account.', code: 'SESSION_CHANGED' }, 409);
        const command = await read(); lastCommand = command;
        if (failure === 'storage') { failure = ''; return json({ error: 'Storage unavailable. Your entries are retained.', code: 'STORAGE' }, 503); }
        state = execute(state, actor, command);
        if (failure === 'lost-reply') { failure = ''; return json({ error: 'The request reply was interrupted. Retry using the same saved entry.', code: 'STORAGE' }, 503); }
        return json(sessionProjection(state, actor));
      }
      return json({ error: 'Not found' }, 404);
    }
    let filename = path.resolve(root, '.' + decodeURIComponent(url.pathname));
    if (!filename.startsWith(root + path.sep) && filename !== root) return json({ error: 'Not found' }, 404);
    try { if (!(await fs.stat(filename)).isFile()) filename = path.join(root, 'index.html'); }
    catch { filename = path.join(root, 'index.html'); }
    response.writeHead(200, { 'Content-Type': mime[path.extname(filename)] || 'application/octet-stream', 'Cache-Control': 'no-store' }); response.end(await fs.readFile(filename));
  } catch (error) { json({ error: error.message, code: /conflict/i.test(error.message) ? 'CONFLICT' : 'VALIDATION' }, /conflict/i.test(error.message) ? 409 : 422); }
});
server.listen(5184, '127.0.0.1', () => console.log('Isolated production UI host: http://127.0.0.1:5184 (memory only)'));
