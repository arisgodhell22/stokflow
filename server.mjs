#!/usr/bin/env node
/**
 * StokFlow — server statis lokal tanpa dependensi.
 * Jalankan:  node server.mjs            (atau: node server.mjs --open)
 * Lalu buka: http://localhost:4173
 */
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 4173;
const HOST = process.env.HOST || '127.0.0.1';
const SHOULD_OPEN = process.argv.includes('--open');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    ...headers,
  });
  res.end(body);
}

function resolveSafe(urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const clean = decoded.replace(/\\/g, '/');
  const relative = clean.replace(/^\/+/, '');
  const target = path.resolve(ROOT, relative || 'index.html');
  if (target !== ROOT && !target.startsWith(ROOT + path.sep)) return null;
  return target;
}

const server = http.createServer(async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    send(res, 405, 'Metode tidak diizinkan.', { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD' });
    return;
  }

  let pathname;
  try {
    pathname = new URL(req.url, `http://${req.headers.host || 'localhost'}`).pathname;
  } catch {
    send(res, 400, 'Permintaan tidak valid.', { 'Content-Type': 'text/plain; charset=utf-8' });
    return;
  }

  let filePath = resolveSafe(pathname);
  if (!filePath) {
    send(res, 403, 'Akses ditolak.', { 'Content-Type': 'text/plain; charset=utf-8' });
    return;
  }

  try {
    let info = await stat(filePath);
    if (info.isDirectory()) {
      filePath = path.join(filePath, 'index.html');
      info = await stat(filePath);
    }
    if (!info.isFile()) throw Object.assign(new Error('Not a file'), { code: 'ENOENT' });

    const ext = path.extname(filePath).toLowerCase();
    const type = MIME_TYPES[ext] || 'application/octet-stream';
    const isShell = ext === '.html' || ext === '.webmanifest' || path.basename(filePath) === 'sw.js';
    const headers = {
      'Content-Type': type,
      'Content-Length': info.size,
      'Cache-Control': isShell ? 'no-cache' : 'no-cache, must-revalidate',
      'Last-Modified': info.mtime.toUTCString(),
    };
    if (path.basename(filePath) === 'sw.js') headers['Service-Worker-Allowed'] = '/';

    if (req.method === 'HEAD') {
      send(res, 200, '', headers);
      return;
    }
    const body = await readFile(filePath);
    send(res, 200, body, headers);
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
      send(res, 404, `404 — Berkas tidak ditemukan: ${pathname}`, { 'Content-Type': 'text/plain; charset=utf-8' });
    } else {
      console.error('Kesalahan server:', err);
      send(res, 500, '500 — Terjadi kesalahan pada server.', { 'Content-Type': 'text/plain; charset=utf-8' });
    }
  }
});

server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    console.error(`\n  Port ${PORT} sudah dipakai aplikasi lain.`);
    console.error(`  Tutup aplikasi tersebut, atau jalankan dengan port berbeda:`);
    console.error(`  PowerShell : $env:PORT=4180; node server.mjs`);
    console.error(`  CMD        : set PORT=4180 && node server.mjs\n`);
  } else {
    console.error('Gagal menjalankan server:', err);
  }
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  const url = `http://localhost:${PORT}`;
  console.log('');
  console.log('  StokFlow — Inventory Manager');
  console.log('  ────────────────────────────────────────────');
  console.log(`  Aplikasi berjalan di : ${url}`);
  console.log('  Hentikan server       : tekan Ctrl + C');
  console.log('  Data tersimpan di browser (localStorage), bukan di folder ini.');
  console.log('');

  if (SHOULD_OPEN) {
    try {
      if (process.platform === 'win32') {
        spawn('cmd', ['/c', 'start', '', url], { stdio: 'ignore', detached: true }).unref();
      } else if (process.platform === 'darwin') {
        spawn('open', [url], { stdio: 'ignore', detached: true }).unref();
      } else {
        spawn('xdg-open', [url], { stdio: 'ignore', detached: true }).unref();
      }
    } catch {
      console.log(`  Buka manual di browser: ${url}`);
    }
  }
});

process.on('SIGINT', () => {
  console.log('\n  Server StokFlow dihentikan. Sampai jumpa!');
  process.exit(0);
});
