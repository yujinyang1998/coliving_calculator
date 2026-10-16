import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

// Never serve the repository root: it contains private bills and extracted data.
const assets = new Map([
  ['/', ['../apps/preview/index.html', 'text/html']],
  ['/app.js', ['../apps/preview/app.js', 'text/javascript']],
  ['/style.css', ['../apps/preview/style.css', 'text/css']],
  ['/engine.js', ['../packages/calculation/index.js', 'text/javascript']],
  ['/example.js', ['../tests/fixtures/excel-example.js', 'text/javascript']],
]);
export function createPreviewServer() {
  return createServer(async (req, res) => {
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (!['GET', 'HEAD'].includes(req.method)) { res.writeHead(405); res.end(); return; }
    const asset = assets.get(req.url);
    if (!asset) { res.writeHead(404); res.end('Not found'); return; }
    try {
      const body = await readFile(new URL(asset[0], import.meta.url));
      res.setHeader('Content-Type', `${asset[1]}; charset=utf-8`);
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch { res.writeHead(500); res.end('Preview asset unavailable'); }
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createPreviewServer().listen(4173, '127.0.0.1', () => console.log('Local preview: http://127.0.0.1:4173'));
}