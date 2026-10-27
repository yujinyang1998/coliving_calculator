import { createServer } from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { createBillingV3Api } from '../apps/api/billing-v3.js';
import { ApiError } from '../apps/api/errors.js';
import { createBillingV3Repository } from '../packages/billing-v3/repository.js';
import { developmentAccounts } from '../apps/client/src/development-accounts.js';
import { createDevelopmentModel, developmentClaims } from './dev-fixture.js';

export const developmentOrigin = 'http://127.0.0.1:5173';
const denied = () => new ApiError('Choose a fictional local account.', 401, 'AUTH');

function sqlStatements(sql) {
  const statements = []; let buffer = '';
  for (const line of sql.split(/\r?\n/)) {
    if (!line.trim() || /^\s*--/.test(line)) continue;
    buffer += `${line}\n`;
    if (/^\s*CREATE TRIGGER/i.test(buffer) ? /END;\s*$/i.test(buffer) : /;\s*$/.test(buffer)) { statements.push(buffer.trim()); buffer = ''; }
  }
  if (buffer.trim()) throw new Error('The current database migration has an incomplete statement.');
  return statements;
}

export async function createDevelopmentBackend({ root = process.cwd(), persistencePath = resolve(root, '.wrangler/local-billing-v3'), port = 5184 } = {}) {
  const runtime = new Miniflare({ ...convertV4MiniflareOptions({ name: 'coliving-fictional-local', compatibilityDate: '2026-10-12', modules: true,
    script: 'export default {fetch(){return new Response("Local D1 binding only",{status:404})}}',
    host: '127.0.0.1', port: 0, d1Databases: { DB: 'coliving-fictional-local' } }), resourcePersistencePath: persistencePath });
  let server;
  try {
    const DB = await runtime.getD1Database('DB');
    await DB.prepare('CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT UNIQUE,applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)').run();
    const applied = new Set((await DB.prepare('SELECT name FROM d1_migrations').all()).results.map(row => row.name));
    const migrationDirectory = resolve(root, 'database/billing-v3');
    const names = (await readdir(migrationDirectory)).filter(name => /^\d+_[\w-]+\.sql$/.test(name)).sort();
    for (const name of names) {
      if (applied.has(name)) continue;
      const sql = await readFile(resolve(migrationDirectory, name), 'utf8');
      await DB.batch([...sqlStatements(sql).map(statement => DB.prepare(statement)), DB.prepare('INSERT INTO d1_migrations(name) VALUES(?)').bind(name)]);
    }
    const count = (await DB.prepare('SELECT COUNT(*) AS count FROM bv3_households').first()).count;
    if (!count) await createBillingV3Repository(DB).importModel(createDevelopmentModel());
    else if (count !== 1) throw new Error('The fictional local database contains an unexpected household count.');
    const nonce = randomBytes(24).toString('hex');
    const tokens = new Map(developmentAccounts.map(account => [`local-${nonce}-${account.id}`, account]));
    const api = createBillingV3Api({ verifyIdentity: async request => {
      const account = tokens.get(request.headers.get('Authorization')?.replace(/^Bearer /, ''));
      if (!account) throw denied();
      return developmentClaims(account);
    } });
    const json = (response, value, status = 200) => { response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); response.end(JSON.stringify(value)); };
    server = createServer(async (request, response) => {
      try {
        if (request.headers.host !== new URL(developmentOrigin).host
          || request.headers.origin && request.headers.origin !== developmentOrigin
          || ['cross-site', 'same-site'].includes(request.headers['sec-fetch-site'])) return json(response, { error: 'Use the local development webpage.' }, 403);
        const url = new URL(request.url, developmentOrigin);
        if (url.pathname === '/__dev/session') {
          if (request.method !== 'POST' || request.headers.origin !== developmentOrigin || request.headers['x-coliving-request'] !== '1'
            || request.headers['content-type'] !== 'application/json') return json(response, { error: 'Use the fictional account picker.' }, 403);
          let input = ''; for await (const chunk of request) { input += chunk; if (Buffer.byteLength(input) > 1024) return json(response, { error: 'Account selection is too large.' }, 413); }
          const actor = JSON.parse(input).actor, account = developmentAccounts.find(value => value.id === actor);
          if (!account) return json(response, { error: 'Choose a fictional account.' }, 422);
          const token = [...tokens].find(([, value]) => value.id === actor)[0];
          return json(response, { user: { uid: `fictional-${actor}`, email: account.email, emailVerified: true }, token });
        }
        if (!url.pathname.startsWith('/api/')) return json(response, { error: 'Not found' }, 404);
        const webRequest = new Request(url, { method: request.method, headers: request.headers,
          ...(!['GET', 'HEAD'].includes(request.method) ? { body: Readable.toWeb(request), duplex: 'half' } : {}) });
        const result = await api.fetch(webRequest, { DB, APP_ORIGIN: developmentOrigin, APP_ENV: 'development', AUTH_PROVIDER: 'firebase' });
        response.writeHead(result.status, Object.fromEntries(result.headers));
        if (result.body) await pipeline(Readable.fromWeb(result.body), response); else response.end();
      } catch { if (!response.headersSent) json(response, { error: 'The local development request failed.' }, 500); else response.destroy(); }
    });
    await new Promise((accept, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', accept); });
    return { DB, server, port: server.address().port, async close() {
      const closed = new Promise(resolve => server.close(resolve)); server.closeIdleConnections(); await closed; await runtime.dispose();
    } };
  } catch (error) { server?.close(); await runtime.dispose(); throw error; }
}
