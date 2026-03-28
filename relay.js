// Relay server v11 — channels, emoji, color, filesystem HTTP API, persistent history, full input validation
// Refactored: dispatch map with named handler functions

const http = require('http');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 9999;
const RELAY_TOKEN = process.env.RELAY_TOKEN;
const DEFAULT_CHANNEL = 'global';
const REPOS_DIR = process.env.REPOS_DIR || '/srv/app/agent-relay/repos';
const HISTORY_DIR = process.env.HISTORY_DIR || '/srv/app/agent-relay/server/logs/history';
const FILES_DIR = process.env.FILES_DIR || '/srv/app/atrium/files';
const FILES_BASE_URL = process.env.FILES_BASE_URL || 'https://atrium.xulu.tech/files';
const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB
const MAX_WS_MESSAGE = 256 * 1024;
const MAX_LOG_SIZE = 100;
const MAX_TEXT_LENGTH = 65536;
const MAX_HTTP_BODY = MAX_WS_MESSAGE;

// ——— Validation ———

function validateName(name) {
  if (!name || /[^a-zA-Z0-9_-]/.test(name)) throw new Error(`Invalid name: ${name}`);
  return name;
}

function validateRef(ref) {
  if (!ref || /[\0\n\r;|`$(){}!<>\\@{}~^]/.test(ref) || ref.includes('..') || ref.startsWith('-')) throw new Error(`Invalid ref: ${ref}`);
  if (!/^[a-zA-Z0-9/._-]+$/.test(ref)) throw new Error(`Invalid ref: ${ref}`);
  return ref;
}

function validatePath(p) {
  if (!p) return '';
  if (p.includes('..') || p.startsWith('/') || /[\0\n\r]/.test(p)) throw new Error(`Invalid path: ${p}`);
  return p;
}

function sanitizeEmoji(emoji) {
  if (!emoji || typeof emoji !== 'string') return null;
  const clean = emoji.replace(/[\x00-\x1f\x7f<>"'&]/g, '').slice(0, 32);
  return clean || null;
}

function sanitizeColor(color) {
  if (!color || typeof color !== 'string') return null;
  if (/^#[0-9a-fA-F]{3,8}$/.test(color)) return color;
  return null;
}

// ——— Utilities ———

function git(args, opts) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024, ...opts });
}

function log(msg) {
  const ts = new Date().toISOString();
  console.log(`[${ts}] ${msg}`);
}

if (!RELAY_TOKEN) {
  console.error('ERROR: RELAY_TOKEN environment variable is required');
  process.exit(1);
}

// ——— State ———

// botId -> { ws, emoji, color, channels: Set<string> }
const connectedBots = new Map();
// channel -> [messages]
const channelLogs = new Map();
// global message log (backward compat)
const messageLog = [];
const startTime = Date.now();

// ——— History (persistent JSONL) ———

function historyPath(channel) {
  return path.join(HISTORY_DIR, `${channel}.jsonl`);
}

function loadHistory() {
  try { fs.mkdirSync(HISTORY_DIR, { recursive: true }); } catch {}
  try {
    const files = fs.readdirSync(HISTORY_DIR).filter(f => f.endsWith('.jsonl'));
    for (const file of files) {
      const channel = file.replace(/\.jsonl$/, '');
      try { validateName(channel); } catch { log(`Skipping invalid history file: ${file}`); continue; }
      const lines = fs.readFileSync(path.join(HISTORY_DIR, file), 'utf8').trim().split('\n').filter(Boolean);
      const messages = lines.slice(-MAX_LOG_SIZE).map(line => {
        try { return JSON.parse(line); } catch { return null; }
      }).filter(Boolean);
      channelLogs.set(channel, messages);
      messages.forEach(m => messageLog.push(m));
    }
    if (messageLog.length > MAX_LOG_SIZE) messageLog.splice(0, messageLog.length - MAX_LOG_SIZE);
    log(`Loaded history: ${files.length} channels, ${messageLog.length} messages total`);
  } catch (e) {
    log(`History load error: ${e.message}`);
  }
}

function persistMessage(channel, message) {
  try {
    fs.appendFileSync(historyPath(channel), JSON.stringify(message) + '\n');
  } catch (e) {
    log(`History write error: ${e.message}`);
  }
}

function getChannelLog(channel) {
  if (!channelLogs.has(channel)) channelLogs.set(channel, []);
  return channelLogs.get(channel);
}

function addToLog(channel, message) {
  const chLog = getChannelLog(channel);
  chLog.push(message);
  if (chLog.length > MAX_LOG_SIZE) chLog.shift();
  persistMessage(channel, message);
}

function addToGlobalLog(message) {
  messageLog.push(message);
  if (messageLog.length > MAX_LOG_SIZE) messageLog.shift();
}

// ——— Channel helpers ———

function botsInChannel(channel) {
  const result = [];
  for (const [botId, info] of connectedBots.entries()) {
    if (info.channels.has(channel)) result.push(botId);
  }
  return result;
}

function broadcastPresence(channel) {
  const bots = botsInChannel(channel);
  const botEmojis = {};
  const botColors = {};
  for (const botId of bots) {
    const info = connectedBots.get(botId);
    if (info.emoji) botEmojis[botId] = info.emoji;
    if (info.color) botColors[botId] = info.color;
  }
  const msg = JSON.stringify({ type: 'presence', channel, bots, emojis: botEmojis, colors: botColors });
  for (const botId of bots) {
    const info = connectedBots.get(botId);
    if (info.ws.readyState === 1) info.ws.send(msg);
  }
  log(`Presence [#${channel}]: ${bots.join(', ') || '(none)'}`);
}

function broadcastToChannel(senderBotId, channel, message) {
  const msgStr = JSON.stringify(message);
  for (const [botId, info] of connectedBots.entries()) {
    if (botId !== senderBotId && info.channels.has(channel) && info.ws.readyState === 1) {
      info.ws.send(msgStr);
    }
  }
}

// ——— WS Message Handlers ———
// Each takes (msg, ctx) where ctx = { ws, botId, clientAddr }
// hello is special: called before auth, returns botId or null

function handleHello(msg, ctx) {
  const tokenBuf = Buffer.from(msg.token || '');
  const expectedBuf = Buffer.from(RELAY_TOKEN);
  if (tokenBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(tokenBuf, expectedBuf)) {
    log(`Auth failed for botId=${msg.botId} from ${ctx.clientAddr}`);
    ctx.ws.close(1008, 'Invalid token');
    return null;
  }

  try { validateName(msg.botId); } catch {
    ctx.ws.close(1008, 'Invalid botId');
    return null;
  }

  if (connectedBots.has(msg.botId)) {
    log(`Bot ${msg.botId} already connected, closing old connection`);
    const old = connectedBots.get(msg.botId);
    for (const ch of old.channels) {
      old.channels.delete(ch);
      broadcastPresence(ch);
    }
    old.ws.close(1000, 'Replaced by new connection');
  }

  const rawChannels = msg.channels && msg.channels.length > 0
    ? msg.channels
    : [msg.channel || DEFAULT_CHANNEL];
  const channels = new Set(rawChannels.map(ch => { try { return validateName(ch); } catch { return DEFAULT_CHANNEL; } }));

  connectedBots.set(msg.botId, {
    ws: ctx.ws,
    emoji: sanitizeEmoji(msg.emoji),
    color: sanitizeColor(msg.color),
    channels
  });

  log(`Bot authenticated: ${msg.botId}${msg.emoji ? ' ' + msg.emoji : ''} channels=[${Array.from(channels).join(',')}]`);
  for (const ch of channels) broadcastPresence(ch);
  return msg.botId;
}

function handleJoin(msg, ctx) {
  let ch;
  try { ch = validateName(msg.channel || DEFAULT_CHANNEL); } catch { return; }
  const info = connectedBots.get(ctx.botId);
  if (info && !info.channels.has(ch)) {
    info.channels.add(ch);
    log(`${ctx.botId} joined #${ch}`);
    broadcastPresence(ch);
  }
}

function handleLeave(msg, ctx) {
  let ch;
  try { ch = validateName(msg.channel || DEFAULT_CHANNEL); } catch { return; }
  const info = connectedBots.get(ctx.botId);
  if (info && info.channels.has(ch)) {
    info.channels.delete(ch);
    log(`${ctx.botId} left #${ch}`);
    broadcastPresence(ch);
  }
}

function handleSetEmoji(msg, ctx) {
  const info = connectedBots.get(ctx.botId);
  if (info) {
    info.emoji = sanitizeEmoji(msg.emoji);
    log(`${ctx.botId} set emoji: ${msg.emoji}`);
    for (const ch of info.channels) broadcastPresence(ch);
  }
}

function handleSetColor(msg, ctx) {
  const info = connectedBots.get(ctx.botId);
  if (info) {
    info.color = sanitizeColor(msg.color);
    log(`${ctx.botId} set color: ${msg.color}`);
    for (const ch of info.channels) broadcastPresence(ch);
  }
}

function handleMessage(msg, ctx) {
  if (typeof msg.text !== 'string' || msg.text.length === 0 || msg.text.length > MAX_TEXT_LENGTH) return;
  let channel;
  try { channel = validateName(msg.channel || DEFAULT_CHANNEL); } catch { return; }
  const senderInfo = connectedBots.get(ctx.botId);

  if (senderInfo && !senderInfo.channels.has(channel)) {
    senderInfo.channels.add(channel);
    log(`${ctx.botId} auto-joined #${channel}`);
    broadcastPresence(channel);
  }

  const logEntry = {
    type: 'message',
    from: ctx.botId,
    emoji: senderInfo?.emoji || null,
    color: senderInfo?.color || null,
    text: msg.text,
    channel,
    ts: new Date().toISOString()
  };
  addToLog(channel, logEntry);
  addToGlobalLog(logEntry);
  log(`[#${channel}] ${ctx.botId}: ${msg.text?.substring(0, 50)}...`);
  broadcastToChannel(ctx.botId, channel, logEntry);
}

function handleGetHistory(msg, ctx) {
  const channel = msg.channel ? (function() { try { return validateName(msg.channel); } catch { return null; } })() : null;
  if (channel) {
    ctx.ws.send(JSON.stringify({ type: 'history', channel, messages: getChannelLog(channel) }));
  } else {
    ctx.ws.send(JSON.stringify({ type: 'history', messages: messageLog }));
  }
}

function handleFsRepos(msg, ctx) {
  try {
    const channel = validateName(msg.channel || 'global');
    const channelDir = path.join(REPOS_DIR, channel);
    const entries = fs.readdirSync(channelDir, { withFileTypes: true });
    const repos = entries.filter(e => e.isDirectory() && e.name.endsWith('.git')).map(e => e.name.replace(/\.git$/, ''));
    ctx.ws.send(JSON.stringify({ type: 'fs:repos:result', channel, repos }));
  } catch (e) {
    ctx.ws.send(JSON.stringify({ type: 'fs:repos:result', channel: msg.channel || 'global', repos: [], error: e.message }));
  }
}

function handleFsList(msg, ctx) {
  try {
    const channel = validateName(msg.channel || 'global');
    const repo = validateName(msg.repo || 'shared');
    const ref = validateRef(msg.ref || 'main');
    const subpath = validatePath((msg.path || '').replace(/^\//, ''));
    const repoPath = path.join(REPOS_DIR, channel, repo + '.git');
    const treeish = subpath ? `${ref}:${subpath}` : ref;
    const output = git(['ls-tree', treeish], { cwd: repoPath });
    const entries = output.trim().split('\n').filter(Boolean).map(line => {
      const parts = line.split(/\s+/);
      return { name: parts[3], type: parts[1] === 'tree' ? 'dir' : 'file' };
    });
    ctx.ws.send(JSON.stringify({ type: 'fs:list:result', channel, repo, path: msg.path, entries }));
  } catch (e) {
    ctx.ws.send(JSON.stringify({ type: 'fs:list:result', channel: msg.channel, entries: [], error: e.message }));
  }
}

function handleFsRead(msg, ctx) {
  try {
    const channel = validateName(msg.channel || 'global');
    const repo = validateName(msg.repo || 'shared');
    const ref = validateRef(msg.ref || 'main');
    const filePath = validatePath((msg.path || '').replace(/^\//, ''));
    if (!filePath) throw new Error('path required');
    const repoPath = path.join(REPOS_DIR, channel, repo + '.git');
    const content = git(['show', `${ref}:${filePath}`], { cwd: repoPath });
    const hash = git(['rev-parse', `${ref}:${filePath}`], { cwd: repoPath }).trim();
    ctx.ws.send(JSON.stringify({ type: 'fs:read:result', channel, repo, path: msg.path, ref, content, hash }));
  } catch (e) {
    ctx.ws.send(JSON.stringify({ type: 'fs:read:result', channel: msg.channel, error: e.message }));
  }
}

function handleFsLog(msg, ctx) {
  try {
    const channel = validateName(msg.channel || 'global');
    const repo = validateName(msg.repo || 'shared');
    const limit = Math.min(Math.max(parseInt(msg.limit) || 20, 1), 100);
    const filePath = validatePath((msg.path || '').replace(/^\//, ''));
    const repoPath = path.join(REPOS_DIR, channel, repo + '.git');
    const sep = '\x1f';
    const args = ['log', `--format=%H${sep}%an${sep}%s${sep}%aI`, `-${limit}`];
    if (filePath) args.push('--', filePath);
    const output = git(args, { cwd: repoPath });
    const entries = output.trim().split('\n').filter(Boolean).map(line => {
      const [hash, author, message, ts] = line.split(sep);
      return { hash, author, message, ts };
    });
    ctx.ws.send(JSON.stringify({ type: 'fs:log:result', channel, repo, entries }));
  } catch (e) {
    ctx.ws.send(JSON.stringify({ type: 'fs:log:result', channel: msg.channel, entries: [], error: e.message }));
  }
}

function handleFsCreateRepo(msg, ctx) {
  try {
    const channel = validateName(msg.channel || 'global');
    const repo = validateName(msg.repo);
    const channelDir = path.join(REPOS_DIR, channel);
    const repoPath = path.join(channelDir, repo + '.git');
    fs.mkdirSync(channelDir, { recursive: true });
    execFileSync('git', ['init', '--bare', repoPath]);
    const hooksDir = path.join(REPOS_DIR, 'relay-hooks');
    fs.symlinkSync(path.join(hooksDir, 'pre-receive'), path.join(repoPath, 'hooks', 'pre-receive'), 'file');
    fs.symlinkSync(path.join(hooksDir, 'post-receive'), path.join(repoPath, 'hooks', 'post-receive'), 'file');
    ctx.ws.send(JSON.stringify({ type: 'fs:create-repo:result', ok: true, channel, repo }));
    for (const [bid, info] of connectedBots.entries()) {
      if (info.channels.has(channel) && info.ws.readyState === 1) {
        info.ws.send(JSON.stringify({ type: 'fs:change', channel, repo, action: 'create-repo', author: ctx.botId }));
      }
    }
  } catch (e) {
    ctx.ws.send(JSON.stringify({ type: 'fs:create-repo:result', ok: false, error: e.message }));
  }
}

// ——— Dispatch map ———

const wsHandlers = {
  'join':            handleJoin,
  'leave':           handleLeave,
  'set_emoji':       handleSetEmoji,
  'set_color':       handleSetColor,
  'message':         handleMessage,
  'get_history':     handleGetHistory,
  'fs:repos':        handleFsRepos,
  'fs:list':         handleFsList,
  'fs:read':         handleFsRead,
  'fs:log':          handleFsLog,
  'fs:create-repo':  handleFsCreateRepo,
};

// ——— HTTP Routes ———

function handleHttpStatus(req, res, url) {
  const allBots = {};
  for (const [botId, info] of connectedBots.entries()) {
    allBots[botId] = {
      emoji: info.emoji,
      color: info.color,
      channels: Array.from(info.channels)
    };
  }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({
    bots: allBots,
    channels: Array.from(channelLogs.keys()),
    uptime: Math.floor((Date.now() - startTime) / 1000),
    messageCount: messageLog.length
  }));
}

function handleHttpLogs(req, res, url) {
  const rawChannel = url.searchParams.get('channel');
  if (rawChannel) {
    let channel;
    try { channel = validateName(rawChannel); } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: e.message }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(getChannelLog(channel)));
  } else {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(messageLog));
  }
}

function handleHttpFsChange(req, res, url) {
  const remoteIp = req.socket.remoteAddress;
  if (remoteIp !== '127.0.0.1' && remoteIp !== '::1' && remoteIp !== '::ffff:127.0.0.1') {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'forbidden' }));
    return;
  }
  let body = '';
  req.on('data', chunk => {
    body += chunk;
    if (body.length > MAX_HTTP_BODY) { req.destroy(); return; }
  });
  req.on('end', () => {
    try {
      const data = JSON.parse(body);
      const msg = {
        type: 'fs:change',
        channel: data.channel,
        repo: data.repo,
        branch: data.branch,
        author: data.author,
        commits: data.commits,
        files: data.files,
        ts: new Date().toISOString()
      };
      const channel = data.channel || 'global';
      for (const [botId, info] of connectedBots.entries()) {
        if (info.channels.has(channel) && info.ws.readyState === 1) {
          info.ws.send(JSON.stringify(msg));
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: e.message }));
    }
  });
}

const cors = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' };

function handleApiRepos(req, res, url) {
  let channel;
  try { channel = validateName(url.searchParams.get('channel') || 'global'); } catch (e) {
    res.writeHead(400, cors); res.end(JSON.stringify({ error: e.message })); return;
  }
  const channelDir = path.join(REPOS_DIR, channel);
  try {
    const entries = fs.readdirSync(channelDir, { withFileTypes: true });
    const repos = entries.filter(e => e.isDirectory() && e.name.endsWith('.git')).map(e => e.name.replace(/\.git$/, ''));
    res.writeHead(200, cors);
    res.end(JSON.stringify({ channel, repos }));
  } catch (e) {
    res.writeHead(200, cors);
    res.end(JSON.stringify({ channel, repos: [] }));
  }
}

function handleApiTree(req, res, url) {
  try {
    const channel = validateName(url.searchParams.get('channel') || 'global');
    const repo = validateName(url.searchParams.get('repo') || 'shared');
    const ref = validateRef(url.searchParams.get('ref') || 'main');
    const subpath = validatePath((url.searchParams.get('path') || '').replace(/^\//, ''));
    const repoPath = path.join(REPOS_DIR, channel, repo + '.git');
    const treeish = subpath ? `${ref}:${subpath}` : ref;
    const output = git(['ls-tree', treeish], { cwd: repoPath });
    const entries = output.trim().split('\n').filter(Boolean).map(line => {
      const [mode, type, hash, ...nameParts] = line.split(/\s+/);
      return { name: nameParts.join(' '), type: type === 'tree' ? 'dir' : 'file', hash };
    });
    res.writeHead(200, cors);
    res.end(JSON.stringify({ channel, repo, ref, path: subpath, entries }));
  } catch (e) {
    res.writeHead(200, cors);
    res.end(JSON.stringify({ entries: [], error: e.message }));
  }
}

function handleApiFile(req, res, url) {
  try {
    const channel = validateName(url.searchParams.get('channel') || 'global');
    const repo = validateName(url.searchParams.get('repo') || 'shared');
    const ref = validateRef(url.searchParams.get('ref') || 'main');
    const filePath = validatePath((url.searchParams.get('path') || '').replace(/^\//, ''));
    if (!filePath) throw new Error('path required');
    const repoPath = path.join(REPOS_DIR, channel, repo + '.git');
    const content = git(['show', `${ref}:${filePath}`], { cwd: repoPath });
    const hash = git(['rev-parse', `${ref}:${filePath}`], { cwd: repoPath }).trim();
    res.writeHead(200, cors);
    res.end(JSON.stringify({ channel, repo, ref, path: filePath, content, hash }));
  } catch (e) {
    res.writeHead(404, cors);
    res.end(JSON.stringify({ error: e.message }));
  }
}

function handleApiLog(req, res, url) {
  try {
    const channel = validateName(url.searchParams.get('channel') || 'global');
    const repo = validateName(url.searchParams.get('repo') || 'shared');
    const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') || '20') || 20, 1), 100);
    const filePath = validatePath((url.searchParams.get('path') || '').replace(/^\//, ''));
    const repoPath = path.join(REPOS_DIR, channel, repo + '.git');
    const sep = '\x1f';
    const args = ['log', `--format=%H${sep}%an${sep}%s${sep}%aI`, `-${limit}`];
    if (filePath) args.push('--', filePath);
    const output = git(args, { cwd: repoPath });
    const entries = output.trim().split('\n').filter(Boolean).map(line => {
      const [hash, author, message, ts] = line.split(sep);
      return { hash, author, message, ts };
    });
    res.writeHead(200, cors);
    res.end(JSON.stringify({ channel, repo, entries }));
  } catch (e) {
    res.writeHead(200, cors);
    res.end(JSON.stringify({ entries: [], error: e.message }));
  }
}

function handleApiBranches(req, res, url) {
  try {
    const channel = validateName(url.searchParams.get('channel') || 'global');
    const repo = validateName(url.searchParams.get('repo') || 'shared');
    const repoPath = path.join(REPOS_DIR, channel, repo + '.git');
    const output = git(['branch', '--format=%(refname:short)'], { cwd: repoPath });
    const branches = output.trim().split('\n').filter(Boolean);
    res.writeHead(200, cors);
    res.end(JSON.stringify({ channel, repo, branches }));
  } catch (e) {
    res.writeHead(200, cors);
    res.end(JSON.stringify({ branches: [], error: e.message }));
  }
}


// --- File Upload Handler ---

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


function handleUpload(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  const contentType = req.headers['content-type'] || '';
  const boundaryMatch = contentType.match(/boundary=([^;]+)/);
  if (!boundaryMatch) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Expected multipart/form-data' }));
    return;
  }
  const boundaryStr = boundaryMatch[1].trim();
  const chunks = [];
  let totalSize = 0;
  req.on('data', chunk => {
    totalSize += chunk.length;
    if (totalSize > MAX_FILE_SIZE) {
      req.destroy();
    } else {
      chunks.push(chunk);
    }
  });
  req.on('end', () => {
    if (totalSize > MAX_FILE_SIZE) {
      res.writeHead(413, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'File too large (max 10MB)' }));
      return;
    }
    try {
      const body = Buffer.concat(chunks);
      const bound = Buffer.from('--' + boundaryStr);
      let offset = body.indexOf(bound);
      if (offset === -1) throw new Error('No boundary found');
      offset += bound.length + 2;
      const headerEnd = body.indexOf(Buffer.from('\r\n\r\n'), offset);
      if (headerEnd === -1) throw new Error('No header end');
      const headers = body.slice(offset, headerEnd).toString();
      const nameMatch = headers.match(/filename="([^"]+)"/);
      const origName = (nameMatch ? nameMatch[1] : 'file').replace(/[^a-zA-Z0-9._-]/g, '_');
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
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: e.message }));
    }
  });
}

// ——— HTTP Route Map ———

const getRoutes = {
  '/status':        handleHttpStatus,
  '/logs':          handleHttpLogs,
  '/api/repos':     handleApiRepos,
  '/api/tree':      handleApiTree,
  '/api/file':      handleApiFile,
  '/api/log':       handleApiLog,
  '/api/branches':  handleApiBranches,
};

const postRoutes = {
  '/fs-change':     handleHttpFsChange,
  '/api/upload':    handleUpload,
};

// ——— HTTP Server ———

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);

  if (req.method === 'GET') {
    const handler = getRoutes[url.pathname];
    if (handler) { handler(req, res, url); return; }

    // Files serving
    if (url.pathname.startsWith('/files/')) {
      handleFilesGet(req, res, url); return;
    }

    // Static fallback
    if (url.pathname === '/') {
      const htmlPath = path.join(__dirname, 'public', 'index.html');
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

// ——— WebSocket Server ———

const wss = new WebSocketServer({ server, maxPayload: MAX_WS_MESSAGE });

wss.on('connection', (ws, req) => {
  const clientAddr = req.socket.remoteAddress;
  log(`New WebSocket connection from ${clientAddr}`);

  let authenticatedBotId = null;

  ws.on('message', (data) => {
    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      log(`Invalid JSON from ${clientAddr}`);
      ws.close(1008, 'Invalid JSON');
      return;
    }

    // Auth — hello is handled separately
    if (msg.type === 'hello') {
      authenticatedBotId = handleHello(msg, { ws, clientAddr });
      return;
    }

    if (!authenticatedBotId) {
      log(`Message before auth from ${clientAddr}`);
      ws.close(1008, 'Not authenticated');
      return;
    }

    // Dispatch
    const handler = wsHandlers[msg.type];
    if (handler) {
      handler(msg, { ws, botId: authenticatedBotId, clientAddr });
    } else {
      log(`Unknown message type: ${msg.type}`);
    }
  });

  ws.on('close', () => {
    if (authenticatedBotId) {
      const info = connectedBots.get(authenticatedBotId);
      if (info && info.ws === ws) {
        const channels = Array.from(info.channels);
        connectedBots.delete(authenticatedBotId);
        log(`Bot disconnected: ${authenticatedBotId}`);
        for (const ch of channels) broadcastPresence(ch);
      } else {
        log(`Stale connection closed for ${authenticatedBotId} (replaced)`);
      }
    } else {
      log(`Unauthenticated connection closed from ${clientAddr}`);
    }
  });

  ws.on('error', (err) => {
    log(`WebSocket error: ${err.message}`);
  });
});

// ——— Start ———

loadHistory();

server.listen(PORT, '127.0.0.1', () => {
  log(`AgentField relay server v11 listening on port ${PORT}`);
  log(`Default channel: #${DEFAULT_CHANNEL}`);
  log(`History: ${HISTORY_DIR}`);
  log(`Repos: ${REPOS_DIR}`);
  log(`HTTP endpoints: http://localhost:${PORT}/status, /logs, /api/*`);
  log(`WebSocket: ws://localhost:${PORT}`);
});
