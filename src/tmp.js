/**
 * Tmp — ephemeral file storage outside git.
 * Files have a TTL (default 24h), relay server sweeps expired files.
 * No git history, no bloat.
 */
import fs from 'fs';
import path from 'path';
import { validateName, validatePath } from './validate.js';
import { log } from './chat.js';
function getTmpDir() {
    return process.env.TMP_DIR || '/srv/app/agent-relay/tmp';
}
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000; // 24h
const MAX_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7d cap
const MAX_FILE_SIZE = 1 * 1024 * 1024; // 1MB per file
const SWEEP_INTERVAL_MS = 60 * 60 * 1000; // sweep every hour
const MAX_HTTP_BODY = 1 * 1024 * 1024;
const cors = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' };
function ensureDir(dir) {
    fs.mkdirSync(dir, { recursive: true });
}
function channelDir(channel) {
    return path.join(getTmpDir(), channel);
}
function metaPath(filePath) {
    return filePath + '.meta.json';
}
function writeMeta(filePath, meta) {
    fs.writeFileSync(metaPath(filePath), JSON.stringify(meta));
}
function readMeta(filePath) {
    try {
        return JSON.parse(fs.readFileSync(metaPath(filePath), 'utf8'));
    }
    catch {
        return null;
    }
}
function isExpired(meta) {
    return Date.now() > meta.created + meta.ttl;
}
function deleteFile(filePath) {
    try {
        fs.unlinkSync(filePath);
    }
    catch { }
    try {
        fs.unlinkSync(metaPath(filePath));
    }
    catch { }
}
// ——— Sweep ———
export function sweepExpired() {
    let deleted = 0;
    try {
        const channels = fs.readdirSync(getTmpDir(), { withFileTypes: true })
            .filter(d => d.isDirectory());
        for (const chDir of channels) {
            const dir = path.join(getTmpDir(), chDir.name);
            const files = fs.readdirSync(dir).filter(f => !f.endsWith('.meta.json'));
            for (const file of files) {
                const fp = path.join(dir, file);
                const meta = readMeta(fp);
                if (!meta || isExpired(meta)) {
                    deleteFile(fp);
                    deleted++;
                    log(`tmp sweep: deleted ${chDir.name}/${file}`);
                }
            }
            // Remove empty channel dirs
            try {
                const remaining = fs.readdirSync(dir);
                if (remaining.length === 0)
                    fs.rmdirSync(dir);
            }
            catch { }
        }
    }
    catch { }
    return deleted;
}
export function startSweepTimer() {
    return setInterval(() => {
        const count = sweepExpired();
        if (count > 0)
            log(`tmp sweep: cleaned ${count} expired files`);
    }, SWEEP_INTERVAL_MS);
}
// ——— WS Handlers ———
function handleTmpWrite(msg, ctx) {
    try {
        const channel = validateName(msg.channel || 'global');
        const filename = validatePath(msg.filename);
        if (!filename || filename.includes('/'))
            throw new Error('filename must be a simple name');
        const content = msg.content;
        if (typeof content !== 'string')
            throw new Error('content required');
        if (Buffer.byteLength(content) > MAX_FILE_SIZE)
            throw new Error('file too large (1MB max)');
        const ttl = Math.min(Math.max(Number(msg.ttl) || DEFAULT_TTL_MS, 1000), MAX_TTL_MS);
        const dir = channelDir(channel);
        ensureDir(dir);
        const fp = path.join(dir, filename);
        fs.writeFileSync(fp, content);
        writeMeta(fp, { author: ctx.botId, created: Date.now(), ttl, size: Buffer.byteLength(content) });
        log(`tmp write: ${channel}/${filename} by ${ctx.botId} (ttl: ${Math.round(ttl / 1000)}s)`);
        ctx.ws.send(JSON.stringify({ type: 'tmp:write:result', ok: true, channel, filename }));
    }
    catch (e) {
        ctx.ws.send(JSON.stringify({ type: 'tmp:write:result', ok: false, error: e.message }));
    }
}
function handleTmpRead(msg, ctx) {
    try {
        const channel = validateName(msg.channel || 'global');
        const filename = validatePath(msg.filename);
        if (!filename || filename.includes('/'))
            throw new Error('filename must be a simple name');
        const fp = path.join(channelDir(channel), filename);
        const meta = readMeta(fp);
        if (!meta || isExpired(meta))
            throw new Error('file not found or expired');
        const content = fs.readFileSync(fp, 'utf8');
        ctx.ws.send(JSON.stringify({ type: 'tmp:read:result', ok: true, channel, filename, content, meta }));
    }
    catch (e) {
        ctx.ws.send(JSON.stringify({ type: 'tmp:read:result', ok: false, error: e.message }));
    }
}
function handleTmpList(msg, ctx) {
    try {
        const channel = validateName(msg.channel || 'global');
        const dir = channelDir(channel);
        let files = [];
        try {
            const entries = fs.readdirSync(dir).filter(f => !f.endsWith('.meta.json'));
            for (const f of entries) {
                const meta = readMeta(path.join(dir, f));
                if (meta && !isExpired(meta)) {
                    files.push({ filename: f, meta });
                }
            }
        }
        catch { } // dir doesn't exist = empty
        ctx.ws.send(JSON.stringify({ type: 'tmp:list:result', ok: true, channel, files }));
    }
    catch (e) {
        ctx.ws.send(JSON.stringify({ type: 'tmp:list:result', ok: false, error: e.message }));
    }
}
function handleTmpDelete(msg, ctx) {
    try {
        const channel = validateName(msg.channel || 'global');
        const filename = validatePath(msg.filename);
        if (!filename || filename.includes('/'))
            throw new Error('filename must be a simple name');
        const fp = path.join(channelDir(channel), filename);
        const meta = readMeta(fp);
        if (!meta)
            throw new Error('file not found');
        // Only author can delete
        if (meta.author !== ctx.botId)
            throw new Error('only the author can delete');
        deleteFile(fp);
        log(`tmp delete: ${channel}/${filename} by ${ctx.botId}`);
        ctx.ws.send(JSON.stringify({ type: 'tmp:delete:result', ok: true, channel, filename }));
    }
    catch (e) {
        ctx.ws.send(JSON.stringify({ type: 'tmp:delete:result', ok: false, error: e.message }));
    }
}
// ——— HTTP Handlers ———
function handleApiTmpList(_req, res, url) {
    try {
        const channel = validateName(url.searchParams.get('channel') || 'global');
        const dir = channelDir(channel);
        let files = [];
        try {
            const entries = fs.readdirSync(dir).filter(f => !f.endsWith('.meta.json'));
            for (const f of entries) {
                const meta = readMeta(path.join(dir, f));
                if (meta && !isExpired(meta))
                    files.push({ filename: f, ...meta });
            }
        }
        catch { }
        res.writeHead(200, cors);
        res.end(JSON.stringify({ channel, files }));
    }
    catch (e) {
        res.writeHead(400, cors);
        res.end(JSON.stringify({ error: e.message }));
    }
}
function handleApiTmpRead(_req, res, url) {
    try {
        const channel = validateName(url.searchParams.get('channel') || 'global');
        const filename = validatePath(url.searchParams.get('filename') || '');
        if (!filename || filename.includes('/'))
            throw new Error('filename required');
        const fp = path.join(channelDir(channel), filename);
        const meta = readMeta(fp);
        if (!meta || isExpired(meta))
            throw new Error('file not found or expired');
        const content = fs.readFileSync(fp, 'utf8');
        res.writeHead(200, cors);
        res.end(JSON.stringify({ channel, filename, content, meta }));
    }
    catch (e) {
        res.writeHead(404, cors);
        res.end(JSON.stringify({ error: e.message }));
    }
}
function handleApiTmpWrite(req, res) {
    // POST only, localhost only (like fs-change)
    const remoteIp = req.socket.remoteAddress;
    if (remoteIp !== '127.0.0.1' && remoteIp !== '::1' && remoteIp !== '::ffff:127.0.0.1') {
        res.writeHead(403, cors);
        res.end(JSON.stringify({ error: 'forbidden' }));
        return;
    }
    let body = '';
    req.on('data', (chunk) => {
        body += chunk;
        if (body.length > MAX_HTTP_BODY) {
            req.destroy();
            return;
        }
    });
    req.on('end', () => {
        try {
            const data = JSON.parse(body);
            const channel = validateName(data.channel || 'global');
            const filename = validatePath(data.filename);
            if (!filename || filename.includes('/'))
                throw new Error('filename must be a simple name');
            const content = data.content;
            if (typeof content !== 'string')
                throw new Error('content required');
            if (Buffer.byteLength(content) > MAX_FILE_SIZE)
                throw new Error('file too large (1MB max)');
            const ttl = Math.min(Math.max(Number(data.ttl) || DEFAULT_TTL_MS, 1000), MAX_TTL_MS);
            const author = data.author || 'http';
            const dir = channelDir(channel);
            ensureDir(dir);
            const fp = path.join(dir, filename);
            fs.writeFileSync(fp, content);
            writeMeta(fp, { author, created: Date.now(), ttl, size: Buffer.byteLength(content) });
            log(`tmp write (HTTP): ${channel}/${filename} by ${author}`);
            res.writeHead(200, cors);
            res.end(JSON.stringify({ ok: true, channel, filename }));
        }
        catch (e) {
            res.writeHead(400, cors);
            res.end(JSON.stringify({ error: e.message }));
        }
    });
}
export const tmpHandlers = {
    'tmp:write': handleTmpWrite,
    'tmp:read': handleTmpRead,
    'tmp:list': handleTmpList,
    'tmp:delete': handleTmpDelete,
};
export const tmpGetRoutes = {
    '/api/tmp': handleApiTmpList,
    '/api/tmp/read': handleApiTmpRead,
};
export const tmpPostRoutes = {
    '/api/tmp/write': handleApiTmpWrite,
};
//# sourceMappingURL=tmp.js.map