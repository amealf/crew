import path from 'node:path';
import { readFile, stat } from 'node:fs/promises';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const gzipAsync = promisify(gzip);

export const DEFAULT_WEB_DIST_DIR = fileURLToPath(new URL('../../../crew-web/dist', import.meta.url));

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const COMPRESSIBLE_EXTS = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.txt']);

function isInside(root, target) {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
}

export function createStaticHandler(distDir = DEFAULT_WEB_DIST_DIR, options = {}) {
  const root = path.resolve(distDir);
  const cache = new Map();
  const getHtmlHeaders = typeof options.getHtmlHeaders === 'function' ? options.getHtmlHeaders : () => ({});

  async function loadAsset(filePath, fileStat, ext) {
    const cached = cache.get(filePath);
    if (cached && cached.mtimeMs === fileStat.mtimeMs && cached.size === fileStat.size) {
      return cached;
    }
    const raw = await readFile(filePath);
    const shouldCompress = COMPRESSIBLE_EXTS.has(ext) && raw.length >= 1024;
    const gz = shouldCompress ? await gzipAsync(raw, { level: 6 }) : null;
    const etag = `W/"${fileStat.size.toString(16)}-${Math.trunc(fileStat.mtimeMs).toString(16)}"`;
    const entry = { mtimeMs: fileStat.mtimeMs, size: fileStat.size, raw, gz, etag };
    cache.set(filePath, entry);
    return entry;
  }

  return async function serveStatic(req, res, pathname) {
    let decoded;
    try { decoded = decodeURIComponent(pathname); }
    catch { res.writeHead(400); res.end('Bad request'); return; }
    const rel = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
    const candidate = path.resolve(root, rel);
    if (!isInside(root, candidate)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    let fileToServe = candidate;
    let fileStat = await stat(fileToServe).catch(() => null);
    let isSpaFallback = false;
    if (!fileStat || !fileStat.isFile()) {
      // SPA fallback only for extensionless client routes (e.g. /agent)
      if (path.extname(rel)) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      fileToServe = path.join(root, 'index.html');
      fileStat = await stat(fileToServe).catch(() => null);
      isSpaFallback = true;
    }

    if (!fileStat || !fileStat.isFile()) {
      res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html lang="en"><meta charset="utf-8"><title>Crew needs a web build</title>
<body style="font-family:system-ui,sans-serif;max-width:640px;margin:60px auto;padding:0 20px;line-height:1.7">
<h2>Build the Crew workbench</h2>
<p>The web build is missing from <code>${root}</code>.</p>
<p>Run <code>npm install &amp;&amp; npm run build</code> in <code>crew-web</code>, or point <code>crew ui --dist &lt;directory&gt;</code> to an existing build.</p>
</body></html>`);
      return;
    }

    const ext = path.extname(fileToServe).toLowerCase();
    const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
    const asset = await loadAsset(fileToServe, fileStat, ext);
    const isHtml = ext === '.html' || isSpaFallback;
    const isHashedAsset = !isHtml && /^assets\/.+-[A-Za-z0-9_-]{6,}\.[a-z0-9]+$/i.test(rel.replaceAll('\\', '/'));

    const headers = {
      'Content-Type': contentType,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': isHtml
        ? 'no-store'
        : isHashedAsset
          ? 'public, max-age=31536000, immutable'
          : 'public, max-age=3600',
      ...(isHtml ? {} : { ETag: asset.etag }),
      ...(isHtml ? getHtmlHeaders(req, pathname) : {}),
    };

    if (!isHtml && req.headers['if-none-match'] === asset.etag) {
      res.writeHead(304, headers);
      res.end();
      return;
    }

    const acceptEncoding = String(req.headers['accept-encoding'] || '');
    const useGzip = Boolean(asset.gz && /\bgzip\b/i.test(acceptEncoding));
    const body = useGzip ? asset.gz : asset.raw;
    if (useGzip) {
      headers['Content-Encoding'] = 'gzip';
      headers.Vary = 'Accept-Encoding';
    }
    headers['Content-Length'] = String(body.length);

    res.writeHead(200, headers);
    if ((req.method || 'GET').toUpperCase() === 'HEAD') {
      res.end();
      return;
    }
    res.end(body);
  };
}
