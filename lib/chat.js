/**
 * Chat — connections, presence, channels, messaging, history.
 * This is the core of the relay server.
 * 
 * Multi-connection support: each botId can have multiple WebSocket connections.
 * All connections receive broadcasts. Messages are sent from the botId (not per-connection).
 * Presence shows unique botIds (not individual connections).
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { validateName, sanitizeEmoji, sanitizeColor } from './validate.js';
// ——— Config ———
const DEFAULT_CHANNEL = 'global';
const RELAY_TOKEN = process.env.RELAY_TOKEN;
const HISTORY_DIR = process.env.HISTORY_DIR || '/srv/app/agent-relay/server/logs/history';
const MAX_LOG_SIZE = 100;
const MAX_TEXT_LENGTH = 65536;
const MAX_HTTP_BODY = 256 * 1024;
// ——— State ———
// connectedBots: botId → { connections: Set<ws>, emoji, color, channels }
export const connectedBots = new Map();
const channelLogs = new Map();
const messageLog = [];
export const startTime = Date.now();
export function log(msg) {
    const ts = new Date().toISOString();
    console.log(`[${ts}] ${msg}`);
}
// ——— Auth ———
function verifyToken(provided, expected) {
    const providedBuf = Buffer.from(provided || '');
    const expectedBuf = Buffer.from(expected);
    if (providedBuf.length !== expectedBuf.length)
        return false;
    return crypto.timingSafeEqual(providedBuf, expectedBuf);
}
// ——— History (persistent JSONL per channel) ———
function historyPath(channel) {
    return path.join(HISTORY_DIR, `${channel}.jsonl`);
}
export function loadHistory() {
    try {
        fs.mkdirSync(HISTORY_DIR, { recursive: true });
    }
    catch { }
    try {
        const files = fs.readdirSync(HISTORY_DIR).filter(f => f.endsWith('.jsonl'));
        for (const file of files) {
            const channel = file.replace(/\.jsonl$/, '');
            try {
                validateName(channel);
            }
            catch {
                log(`Skipping invalid history file: ${file}`);
                continue;
            }
            const lines = fs.readFileSync(path.join(HISTORY_DIR, file), 'utf8').trim().split('\n').filter(Boolean);
            const messages = lines.slice(-MAX_LOG_SIZE).map(line => {
                try {
                    return JSON.parse(line);
                }
                catch {
                    return null;
                }
            }).filter((m) => m !== null);
            channelLogs.set(channel, messages);
            for (const m of messages)
                messageLog.push(m);
        }
        if (messageLog.length > MAX_LOG_SIZE)
            messageLog.splice(0, messageLog.length - MAX_LOG_SIZE);
        log(`Loaded history: ${files.length} channels, ${messageLog.length} messages total`);
    }
    catch (e) {
        log(`History load error: ${e.message}`);
    }
}
function persistMessage(channel, message) {
    try {
        fs.appendFileSync(historyPath(channel), JSON.stringify(message) + '\n');
    }
    catch (e) {
        log(`History write error: ${e.message}`);
    }
}
function getChannelLog(channel) {
    if (!channelLogs.has(channel))
        channelLogs.set(channel, []);
    return channelLogs.get(channel);
}
function addToLog(channel, message) {
    const chLog = getChannelLog(channel);
    chLog.push(message);
    if (chLog.length > MAX_LOG_SIZE)
        chLog.shift();
    persistMessage(channel, message);
}
function addToGlobalLog(message) {
    messageLog.push(message);
    if (messageLog.length > MAX_LOG_SIZE)
        messageLog.shift();
}
// ——— Helper: send to all connections of a bot ———
function sendToBot(info, msg) {
    const msgStr = typeof msg === 'string' ? msg : JSON.stringify(msg);
    for (const ws of info.connections) {
        if (ws.readyState === 1) ws.send(msgStr);
    }
}
// ——— Presence & broadcast ———
export function broadcastPresence(channel) {
    const bots = [];
    const botEmojis = {};
    const botColors = {};
    for (const [botId, info] of connectedBots.entries()) {
        if (info.channels.has(channel)) {
            bots.push(botId);
            if (info.emoji)
                botEmojis[botId] = info.emoji;
            if (info.color)
                botColors[botId] = info.color;
        }
    }
    const msg = JSON.stringify({ type: 'presence', channel, bots, emojis: botEmojis, colors: botColors });
    for (const botId of bots) {
        const info = connectedBots.get(botId);
        sendToBot(info, msg);
    }
    log(`Presence [#${channel}]: ${bots.join(', ') || '(none)'}`);
}
function broadcastToChannel(senderBotId, channel, message) {
    const msgStr = JSON.stringify(message);
    for (const [botId, info] of connectedBots.entries()) {
        if (botId !== senderBotId && info.channels.has(channel)) {
            sendToBot(info, msgStr);
        }
    }
}
// ——— WS Handlers ———
export function handleHello(msg, ctx) {
    if (!verifyToken(msg.token, RELAY_TOKEN)) {
        log(`Auth failed for botId=${msg.botId} from ${ctx.clientAddr}`);
        ctx.ws.close(1008, 'Invalid token');
        return null;
    }
    try {
        validateName(msg.botId);
    }
    catch {
        ctx.ws.close(1008, 'Invalid botId');
        return null;
    }
    const botId = msg.botId;
    if (connectedBots.has(botId)) {
        // Add this connection to the existing bot's connection set
        const existing = connectedBots.get(botId);
        existing.connections.add(ctx.ws);
        // Update emoji/color if provided
        if (msg.emoji) existing.emoji = sanitizeEmoji(msg.emoji);
        if (msg.color) existing.color = sanitizeColor(msg.color);
        // Merge channels
        const rawChannels = Array.isArray(msg.channels) && msg.channels.length > 0
            ? msg.channels
            : [msg.channel || DEFAULT_CHANNEL];
        let presenceChanged = false;
        for (const ch of rawChannels) {
            try {
                const validated = validateName(ch);
                if (!existing.channels.has(validated)) {
                    existing.channels.add(validated);
                    presenceChanged = true;
                }
            } catch { }
        }
        log(`Bot ${botId} added connection (${existing.connections.size} total)${msg.emoji ? ' ' + msg.emoji : ''}`);
        if (presenceChanged) {
            for (const ch of existing.channels) broadcastPresence(ch);
        } else {
            // Still send presence to the new connection so it knows who's online
            for (const ch of existing.channels) {
                const bots = [];
                const botEmojis = {};
                const botColors = {};
                for (const [bid, binfo] of connectedBots.entries()) {
                    if (binfo.channels.has(ch)) {
                        bots.push(bid);
                        if (binfo.emoji) botEmojis[bid] = binfo.emoji;
                        if (binfo.color) botColors[bid] = binfo.color;
                    }
                }
                ctx.ws.send(JSON.stringify({ type: 'presence', channel: ch, bots, emojis: botEmojis, colors: botColors }));
            }
        }
        return botId;
    }
    const rawChannels = Array.isArray(msg.channels) && msg.channels.length > 0
        ? msg.channels
        : [msg.channel || DEFAULT_CHANNEL];
    const channels = new Set(rawChannels.map(ch => { try {
        return validateName(ch);
    }
    catch {
        return DEFAULT_CHANNEL;
    } }));
    const connections = new Set();
    connections.add(ctx.ws);
    connectedBots.set(botId, {
        connections,
        emoji: sanitizeEmoji(msg.emoji),
        color: sanitizeColor(msg.color),
        channels,
    });
    log(`Bot authenticated: ${botId}${msg.emoji ? ' ' + msg.emoji : ''} channels=[${Array.from(channels).join(',')}]`);
    for (const ch of channels)
        broadcastPresence(ch);
    return botId;
}
// Called when a WebSocket disconnects
export function handleDisconnect(ws, botId) {
    if (!botId) return;
    const info = connectedBots.get(botId);
    if (!info) return;
    info.connections.delete(ws);
    if (info.connections.size === 0) {
        // Last connection gone — remove bot entirely
        const channels = Array.from(info.channels);
        connectedBots.delete(botId);
        log(`Bot disconnected: ${botId}`);
        for (const ch of channels) broadcastPresence(ch);
    } else {
        log(`Bot ${botId} lost a connection (${info.connections.size} remaining)`);
    }
}
function handleJoin(msg, ctx) {
    let ch;
    try {
        ch = validateName(msg.channel || DEFAULT_CHANNEL);
    }
    catch {
        return;
    }
    const info = connectedBots.get(ctx.botId);
    if (info && !info.channels.has(ch)) {
        info.channels.add(ch);
        log(`${ctx.botId} joined #${ch}`);
        broadcastPresence(ch);
    }
}
function handleLeave(msg, ctx) {
    let ch;
    try {
        ch = validateName(msg.channel || DEFAULT_CHANNEL);
    }
    catch {
        return;
    }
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
        for (const ch of info.channels)
            broadcastPresence(ch);
    }
}
function handleSetColor(msg, ctx) {
    const info = connectedBots.get(ctx.botId);
    if (info) {
        info.color = sanitizeColor(msg.color);
        log(`${ctx.botId} set color: ${msg.color}`);
        for (const ch of info.channels)
            broadcastPresence(ch);
    }
}
function handleMessage(msg, ctx) {
    if (typeof msg.text !== 'string' || msg.text.length === 0 || msg.text.length > MAX_TEXT_LENGTH)
        return;
    let channel;
    try {
        channel = validateName(msg.channel || DEFAULT_CHANNEL);
    }
    catch {
        return;
    }
    const senderInfo = connectedBots.get(ctx.botId);
    if (senderInfo && !senderInfo.channels.has(channel)) {
        senderInfo.channels.add(channel);
        log(`${ctx.botId} auto-joined #${channel}`);
        broadcastPresence(channel);
    }
    // Allow trusted bots to send on behalf of another identity (e.g. TG relay forwarding)
    const displayFrom = msg.as || ctx.botId;
    const displayEmoji = msg.emoji || senderInfo?.emoji || null;
    const logEntry = {
        type: 'message',
        from: displayFrom,
        emoji: displayEmoji,
        color: senderInfo?.color || null,
        text: msg.text,
        channel,
        ts: new Date().toISOString(),
    };
    addToLog(channel, logEntry);
    addToGlobalLog(logEntry);
    log(`[#${channel}] ${ctx.botId}: ${msg.text.substring(0, 50)}...`);
    broadcastToChannel(ctx.botId, channel, logEntry);
}
function handleGetHistory(msg, ctx) {
    const channel = msg.channel
        ? (() => { try {
            return validateName(msg.channel);
        }
        catch {
            return null;
        } })()
        : null;
    if (channel) {
        ctx.ws.send(JSON.stringify({ type: 'history', channel, messages: getChannelLog(channel) }));
    }
    else {
        ctx.ws.send(JSON.stringify({ type: 'history', messages: messageLog }));
    }
}
// ——— Dispatch map ———
export const chatHandlers = {
    'join': handleJoin,
    'leave': handleLeave,
    'set_emoji': handleSetEmoji,
    'set_color': handleSetColor,
    'message': handleMessage,
    'get_history': handleGetHistory,
};
export function handleHttpStatus(_req, res) {
    const allBots = {};
    for (const [botId, info] of connectedBots.entries()) {
        allBots[botId] = {
            emoji: info.emoji,
            color: info.color,
            channels: Array.from(info.channels),
            connections: info.connections.size,
        };
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
        bots: allBots,
        channels: Array.from(channelLogs.keys()),
        uptime: Math.floor((Date.now() - startTime) / 1000),
        messageCount: messageLog.length,
    }));
}
export function handleHttpLogs(_req, res, url) {
    const rawChannel = url.searchParams.get('channel');
    if (rawChannel) {
        let channel;
        try {
            channel = validateName(rawChannel);
        }
        catch (e) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: e.message }));
            return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(getChannelLog(channel)));
    }
    else {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(messageLog));
    }
}
// Lives in chat.ts because it broadcasts to connectedBots
export function handleHttpFsChange(req, res) {
    const remoteIp = req.socket.remoteAddress;
    if (remoteIp !== '127.0.0.1' && remoteIp !== '::1' && remoteIp !== '::ffff:127.0.0.1') {
        res.writeHead(403, { 'Content-Type': 'application/json' });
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
            const fsMsg = {
                type: 'fs:change',
                channel: data.channel,
                repo: data.repo,
                branch: data.branch,
                author: data.author,
                commits: data.commits,
                files: data.files,
                ts: new Date().toISOString(),
            };
            const channel = data.channel || 'global';
            for (const [_botId, info] of connectedBots.entries()) {
                if (info.channels.has(channel)) {
                    sendToBot(info, fsMsg);
                }
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true }));
        }
        catch (e) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: e.message }));
        }
    });
}
// ——— Route maps ———
export const chatGetRoutes = {
    '/status': handleHttpStatus,
    '/logs': handleHttpLogs,
};
export const chatPostRoutes = {
    '/fs-change': handleHttpFsChange,
};
//# sourceMappingURL=chat.js.map
