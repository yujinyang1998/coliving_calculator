const json = (value, status) => Response.json(value, {
  status, headers: { 'Cache-Control': 'no-store' },
});

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path === '/api/health' && request.method === 'GET') {
      try {
        const row = await env.DB.prepare('SELECT version FROM schema_metadata WHERE id = 1').first();
        return row?.version === 1 ? json({ status: 'ok' }, 200) : json({ status: 'unavailable' }, 503);
      } catch {
        return json({ status: 'unavailable' }, 503);
      }
    }
    if (path === '/api' || path.startsWith('/api/')) {
      return json({ error: 'Authentication required; data API not enabled' }, 401);
    }
    return env.ASSETS ? env.ASSETS.fetch(request) : json({ error: 'Not found' }, 404);
  },
};