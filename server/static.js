// Visor servido por el propio simulador (STATIC_DIR): una sola imagen y un solo puerto, sin nginx ni Caddy.
// Se usa en la imagen de los alumnos (Dockerfile.alumnos). /api/* sigue yendo a la API; el resto sale de la carpeta
// compilada por Vite, con /config.json (idioma) generado aquí y, como en nginx, index.html si el archivo no existe.
import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
};
const COMPRESS = new Set(['.html', '.js', '.css', '.json', '.svg', '.txt']);

export function withStatic(api, dir, { lang }) {
  const root = path.resolve(dir);
  const cache = new Map(); // ruta → { body, gzip, type, etag }

  const load = (file) => {
    let entry = cache.get(file);
    if (entry) return entry;
    const body = fs.readFileSync(file);
    const ext = path.extname(file).toLowerCase();
    entry = {
      body,
      gzip: COMPRESS.has(ext) && body.length > 1024 ? gzipSync(body) : null,
      type: TYPES[ext] ?? 'application/octet-stream',
      etag: `"${body.length.toString(16)}-${fs.statSync(file).mtimeMs.toString(16)}"`,
    };
    cache.set(file, entry);
    return entry;
  };

  const resolve = (pathname) => {
    let rel;
    try {
      rel = decodeURIComponent(pathname);
    } catch {
      return null;
    }
    const file = path.join(root, rel);
    if (file !== root && !file.startsWith(root + path.sep)) return null;
    try {
      if (fs.statSync(file).isFile()) return file;
    } catch {
      // no existe: index.html
    }
    return path.join(root, 'index.html');
  };

  return (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const { pathname } = url;
    if (pathname === '/api' || pathname.startsWith('/api/') || (req.method !== 'GET' && req.method !== 'HEAD')) {
      return api(req, res);
    }
    if (pathname === '/config.json') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
      res.end(req.method === 'HEAD' ? undefined : JSON.stringify({ lang }));
      return;
    }
    const file = resolve(pathname);
    if (!file) {
      res.writeHead(400);
      res.end();
      return;
    }
    let entry;
    try {
      entry = load(file);
    } catch {
      res.writeHead(404);
      res.end();
      return;
    }
    const headers = {
      'Content-Type': entry.type,
      // Archivos con hash en el nombre: cacheables siempre; el resto (index.html, el mapa) se revalida.
      'Cache-Control': pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
      ETag: entry.etag,
      Vary: 'Accept-Encoding',
    };
    if (req.headers['if-none-match'] === entry.etag) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
    const gzip = entry.gzip && /\bgzip\b/.test(req.headers['accept-encoding'] ?? '');
    const body = gzip ? entry.gzip : entry.body;
    if (gzip) headers['Content-Encoding'] = 'gzip';
    headers['Content-Length'] = body.length;
    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : body);
  };
}
