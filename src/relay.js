/**
 * AgentField relay server v11 — entry point.
 * Wires together chat + git modules, starts HTTP + WS servers.
 */
import http from 'http';
import fs from 'fs';
import path from 'path';
import { WebSocketServer } from 'ws';
import { handleHello, handleDisconnect, chatHandlers, chatGetRoutes, chatPostRoutes, log, loadHistory, } from './chat.js';
import { gitHandlers, gitGetRoutes } from './git.js';
import { tmpHandlers, tmpGetRoutes, tmpPostRoutes, startSweepTimer } from './tmp.js';

import crypto from 'crypto';
const FILES_DIR = process.env.FILES_DIR || '/srv/app/atrium/files';
const FILES_BASE_URL = process.env.FILES_BASE_URL || 'https://atrium.xulu.tech/files';
const MAX_FILE_SIZE = 10 * 1024 * 1024;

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

const PORT = parseInt(process.env.PORT || '9999');
const RELAY_TOKEN = process.env.RELAY_TOKEN;
const MAX_WS_MESSAGE = 256 * 1024;
if (!RELAY_TOKEN) {
    console.error('ERROR: RELAY_TOKEN environment variable is required');
    process.exit(1);
}
// Merge dispatch maps
const wsHandlers = { ...chatHandlers, ...gitHandlers, ...tmpHandlers };
const getRoutes = { ...chatGetRoutes, ...gitGetRoutes, ...tmpGetRoutes };
const postRoutes = { ...chatPostRoutes, ...tmpPostRoutes, '/api/upload': handleUpload };
// ——— HTTP Server ———
const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://localhost:${PORT}`);
    if (req.method === 'GET') {
        if (url.pathname.startsWith('/files/')) { handleFilesGet(req, res, url); return; }
        const handler = getRoutes[url.pathname];
        if (handler) {
            handler(req, res, url);
            return;
        }
        if (url.pathname === '/') {
            const htmlPath = path.join(import.meta.dirname, '..', 'public', 'index.html');
            fs.readFile(htmlPath, (err, data) => {
                if (err) {
                    res.writeHead(500, { 'Content-Type': 'text/plain' });
                    res.end('Error loading UI');
                    return;
                }
                res.writeHead(200, { 'Content-Type': 'text/html' });
                res.end(data);
            });
            return;
        }
    }
    if (req.method === 'POST') {
        const handler = postRoutes[url.pathname];
        if (handler) {
            handler(req, res, url);
            return;
        }
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not Found');
});
// ——— WebSocket Server ———
const wss = new WebSocketServer({ server, maxPayload: MAX_WS_MESSAGE });
wss.on('connection', (ws, req) => {
    const clientAddr = req.socket.remoteAddress || 'unknown';
    log(`New WebSocket connection from ${clientAddr}`);
    let authenticatedBotId = null;
    ws.on('message', (data) => {
        let msg;
        try {
            msg = JSON.parse(data.toString());
        }
        catch {
            log(`Invalid JSON from ${clientAddr}`);
            ws.close(1008, 'Invalid JSON');
            return;
        }
        if (msg.type === 'hello') {
            authenticatedBotId = handleHello(msg, { ws, clientAddr });
            return;
        }
        if (!authenticatedBotId) {
            log(`Message before auth from ${clientAddr}`);
            ws.close(1008, 'Not authenticated');
            return;
        }
        const handler = wsHandlers[msg.type];
        if (handler) {
            handler(msg, { ws, botId: authenticatedBotId, clientAddr });
        }
        else {
            log(`Unknown message type: ${msg.type}`);
        }
    });
    ws.on('close', () => {
        if (authenticatedBotId) {
            handleDisconnect(ws, authenticatedBotId);
        }
        else {
            log(`Unauthenticated connection closed from ${clientAddr}`);
        }
    });
    ws.on('error', (err) => {
        log(`WebSocket error: ${err.message}`);
    });
});
// ——— Start ———
loadHistory();
startSweepTimer();
server.listen(PORT, '127.0.0.1', () => {
    log(`AgentField relay server v11 listening on port ${PORT}`);
    log(`HTTP: http://localhost:${PORT}/status, /logs, /api/*`);
    log(`WebSocket: ws://localhost:${PORT}`);
});
//# sourceMappingURL=relay.js.map
