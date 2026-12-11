// A local web server for romtopsy, with no dependencies (Node.js 18 or later):
//
//   node serve.mjs           -> http://localhost:8000/
//   node serve.mjs 8080      -> another port
//
// It serves this folder to this computer only (127.0.0.1), with the right type for each file: browsers load the
// app's ES modules only as JavaScript, which some servers (Python's on Windows, for one) do not always say they are.
// Stop it with Ctrl+C.

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { join, extname, resolve, sep, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.argv[2] ?? 8000);
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
};

if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  console.error(`Not a port: ${process.argv[2]}`);
  process.exit(1);
}

const server = createServer(async (req, res) => {
  let path;
  try {
    path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch {
    res.writeHead(400).end();
    return;
  }
  if (path.endsWith('/')) path += 'index.html';
  const file = resolve(ROOT, `.${path}`);
  // nothing outside this folder, and not the dot files (.git, .htaccess)
  if ((file !== ROOT && !file.startsWith(ROOT + sep)) || /[\\/]\./.test(file.slice(ROOT.length))) {
    res.writeHead(404).end('Not found');
    return;
  }
  try {
    if (!(await stat(file)).isFile()) throw new Error('not a file');
    const body = await readFile(file);
    res.writeHead(200, {
      'Content-Type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch {
    res.writeHead(404).end('Not found');
  }
});

server.on('error', (err) => {
  console.error(err.code === 'EADDRINUSE' ? `Port ${PORT} is in use: try node serve.mjs ${PORT + 1}` : err.message);
  process.exit(1);
});
server.listen(PORT, '127.0.0.1', () => console.log(`romtopsy: http://localhost:${PORT}/  (Ctrl+C stops it)`));
