/**
 * Hydra relay server — entry point.
 * NIP-01 Nostr relay with HTTP endpoints for files, git, tmp, and status.
 */
import http from 'http';
import fs from 'fs';
import path from 'path';

// ——— Load .env ———
try {
  const envPath = path.join(import.meta.dirname, '..', '.env');
  const lines = fs.readFileSync(envPath, 'utf8').split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.substring(0, eq);
    let val = trimmed.substring(eq + 1);
    if ((val.startsWith("'") && val.endsWith("'")) || (val.startsWith('"') && val.endsWith('"'))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = val;
  }
} catch {}
import crypto from 'crypto';
import { WebSocketServer } from 'ws';
import { EventStore } from './event-store.js';
import { NostrRelay } from './nostr.js';
import { log, startTime, chatGetRoutes, chatPostRoutes } from './chat.js';
import { gitGetRoutes } from './git.js';
import { tmpGetRoutes, tmpPostRoutes, startSweepTimer } from './tmp.js';

const PORT = parseInt(process.env.PORT || '9999');
const MAX_WS_MESSAGE = 256 * 1024;
const DATA_DIR = process.env.DATA_DIR || path.join(import.meta.dirname, '..', 'data');
const FILES_DIR = process.env.FILES_DIR || path.join(import.meta.dirname, '..', 'data', 'files');
const FILES_BASE_URL = process.env.FILES_BASE_URL || `http://localhost:${PORT}/files`;
const MAX_FILE_SIZE = 10 * 1024 * 1024;

// ——— Event Store & Nostr Relay ———
const eventStore = new EventStore(DATA_DIR);
eventStore.load();
const relay = new NostrRelay(eventStore);

// ——— File Upload/Download (kept from Atrium) ———
function handleUpload(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  const contentType = req.headers['content-type'] || '';
  const bm = contentType.match(/boundary=([^;]+)/);
  if (!bm) { res.writeHead(400); res.end(JSON.stringify({ error: 'Expected multipart/form-data' })); return; }
  const boundaryStr = bm[1].trim();
  const chunks = [];
  let totalSize = 0;
  req.on('data', chunk => {
    totalSize += chunk.length;
    if (totalSize <= MAX_FILE_SIZE) chunks.push(chunk);
  });
  req.on('end', () => {
    if (totalSize > MAX_FILE_SIZE) { res.writeHead(413); res.end(JSON.stringify({ error: 'Too large' })); return; }
    try {
      const body = Buffer.concat(chunks);
      const bound = Buffer.from('--' + boundaryStr);
      let offset = body.indexOf(bound);
      if (offset === -1) throw new Error('No boundary');
      offset += bound.length + 2;
      const headerEnd = body.indexOf(Buffer.from('\r\n\r\n'), offset);
      if (headerEnd === -1) throw new Error('No header end');
      const headers = body.slice(offset, headerEnd).toString();
      const nm = headers.match(/filename="([^"]+)"/);
      const origName = (nm ? nm[1] : 'file').replace(/[^a-zA-Z0-9._-]/g, '_');
      const fileStart = headerEnd + 4;
      const endBound = body.indexOf(Buffer.from('\r\n--' + boundaryStr), fileStart);
      const fileData = endBound === -1 ? body.slice(fileStart) : body.slice(fileStart, endBound);
      const id = crypto.randomBytes(8).toString('hex');
      const filename = id + '_' + origName;
      const filePath = path.join(FILES_DIR, filename);
      try { fs.mkdirSync(FILES_DIR, { recursive: true }); } catch {}
      fs.writeFileSync(filePath, fileData);
      const url = FILES_BASE_URL + '/' + filename;
      log('File uploaded: ' + filename + ' (' + fileData.length + ' bytes)');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, url, filename, size: fileData.length }));
    } catch (e) {
      log('Upload error: ' + e.message);
      res.writeHead(500); res.end(JSON.stringify({ error: e.message }));
    }
  });
}

function handleFilesGet(req, res, url) {
  const filename = path.basename(url.pathname.replace('/files/', ''));
  if (!filename || filename.includes('..') || !/^[a-zA-Z0-9._-]+$/.test(filename)) {
    res.writeHead(400); res.end('Bad filename'); return;
  }
  const filePath = path.join(FILES_DIR, filename);
  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404); res.end('Not found'); return; }
    const ext = filename.split('.').pop().toLowerCase();
    const mimes = { png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg', gif:'image/gif',
      webp:'image/webp', pdf:'application/pdf', txt:'text/plain', md:'text/markdown',
      json:'application/json', svg:'image/svg+xml', mp4:'video/mp4', mp3:'audio/mpeg' };
    const ct = mimes[ext] || 'application/octet-stream';
    const displayName = filename.replace(/^[a-f0-9]{16}_/, '');
    res.writeHead(200, { 'Content-Type': ct, 'Access-Control-Allow-Origin': '*',
      'Content-Disposition': 'inline; filename="' + displayName + '"' });
    res.end(data);
  });
}

// ——— HTTP Status (Nostr-aware) ———
function handleStatus(_req, res) {
  const stats = relay.getStats();
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({
    relay: 'hydra-atrium',
    protocol: 'NIP-01',
    ...stats,
    uptime: Math.floor((Date.now() - startTime) / 1000),
  }));
}

// ——— Route Maps ———
const getRoutes = {
  '/status': handleStatus,
  ...gitGetRoutes,
  ...tmpGetRoutes,
};
const postRoutes = {
  ...chatPostRoutes,  // /fs-change
  ...tmpPostRoutes,
  '/api/upload': handleUpload,
};

// ——— HTTP Server ———
const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  if (req.method === 'GET') {
    if (url.pathname.startsWith('/files/')) { handleFilesGet(req, res, url); return; }
    const handler = getRoutes[url.pathname];
    if (handler) { handler(req, res, url); return; }
    if (url.pathname === '/') {
      const htmlPath = path.join(import.meta.dirname, '..', 'public', 'index.html');
      fs.readFile(htmlPath, (err, data) => {
        if (err) { res.writeHead(500, { 'Content-Type': 'text/plain' }); res.end('Error loading UI'); return; }
        res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(data);
      });
      return;
    }
  }
  if (req.method === 'POST') {
    const handler = postRoutes[url.pathname];
    if (handler) { handler(req, res, url); return; }
  }
  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Not Found');
});

// ——— WebSocket Server (NIP-01) ———
const wss = new WebSocketServer({ server, maxPayload: MAX_WS_MESSAGE });
wss.on('connection', (ws, req) => {
  const clientAddr = req.socket.remoteAddress || 'unknown';
  const conn = relay.handleConnect(ws, clientAddr);

  ws.on('message', (data) => {
    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      log(`Invalid JSON from ${clientAddr}`);
      ws.close(1008, 'Invalid JSON');
      return;
    }
    relay.handleMessage(conn, msg);
  });

  ws.on('close', () => {
    relay.handleDisconnect(conn);
  });

  ws.on('error', (err) => {
    log(`WebSocket error: ${err.message}`);
  });
});

// ——— Start ———
startSweepTimer();
log(`Event store loaded: ${eventStore.size} events`);
const BIND_ADDR = process.env.BIND_ADDR || '127.0.0.1';
server.listen(PORT, BIND_ADDR, () => {
  log(`Hydra relay server listening on port ${PORT}`);
  log(`Protocol: NIP-01 (Nostr)`);
  log(`HTTP: http://localhost:${PORT}/status, /api/*`);
  log(`WebSocket: ws://localhost:${PORT}`);
});
