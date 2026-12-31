// Local preview: node scripts/serve.mjs
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
const T = { html: 'text/html', js: 'text/javascript', json: 'application/json' };
createServer(async (q, r) => {
  const p = new URL(q.url, 'http://x').pathname;
  try {
    const f = p.endsWith('/') ? p + 'index.html' : p;
    const b = await readFile(new URL('../site' + f, import.meta.url));
    r.writeHead(200, { 'Content-Type': T[f.split('.').pop()] ?? 'application/octet-stream', 'Cache-Control': 'no-store' }).end(b);
  } catch { r.writeHead(404).end(); }
}).listen(4173, '127.0.0.1');
