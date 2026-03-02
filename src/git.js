/**
 * Git filesystem — git utility, fs:* WS handlers, /api/* HTTP handlers.
 * Distinct concern from chat: different validation, different I/O (shelling out to git),
 * different risk profile.
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { validateName, validateRef, validatePath } from './validate.js';
import { connectedBots } from './chat.js';
const REPOS_DIR = process.env.REPOS_DIR || '/srv/app/agent-relay/repos';
const cors = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' };
// ——— Git utility ———
export function git(args, opts) {
    return execFileSync('git', args, {
        encoding: 'utf8',
        maxBuffer: 10 * 1024 * 1024,
        ...opts,
    });
}
// ——— WS Handlers ———
function handleFsRepos(msg, ctx) {
    try {
        const channel = validateName(msg.channel || 'global');
        const channelDir = path.join(REPOS_DIR, channel);
        const entries = fs.readdirSync(channelDir, { withFileTypes: true });
        const repos = entries.filter(e => e.isDirectory() && e.name.endsWith('.git')).map(e => e.name.replace(/\.git$/, ''));
        ctx.ws.send(JSON.stringify({ type: 'fs:repos:result', channel, repos }));
    }
    catch (e) {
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
    }
    catch (e) {
        ctx.ws.send(JSON.stringify({ type: 'fs:list:result', channel: msg.channel, entries: [], error: e.message }));
    }
}
function handleFsRead(msg, ctx) {
    try {
        const channel = validateName(msg.channel || 'global');
        const repo = validateName(msg.repo || 'shared');
        const ref = validateRef(msg.ref || 'main');
        const filePath = validatePath((msg.path || '').replace(/^\//, ''));
        if (!filePath)
            throw new Error('path required');
        const repoPath = path.join(REPOS_DIR, channel, repo + '.git');
        const content = git(['show', `${ref}:${filePath}`], { cwd: repoPath });
        const hash = git(['rev-parse', `${ref}:${filePath}`], { cwd: repoPath }).trim();
        ctx.ws.send(JSON.stringify({ type: 'fs:read:result', channel, repo, path: msg.path, ref, content, hash }));
    }
    catch (e) {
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
        if (filePath)
            args.push('--', filePath);
        const output = git(args, { cwd: repoPath });
        const entries = output.trim().split('\n').filter(Boolean).map(line => {
            const [hash, author, message, ts] = line.split(sep);
            return { hash, author, message, ts };
        });
        ctx.ws.send(JSON.stringify({ type: 'fs:log:result', channel, repo, entries }));
    }
    catch (e) {
        ctx.ws.send(JSON.stringify({ type: 'fs:log:result', channel: msg.channel, entries: [], error: e.message }));
    }
}
function bootstrapChannelStructure(repoPath, channel) {
    const tmpDir = fs.mkdtempSync('/tmp/atrium-bootstrap-');
    try {
        execFileSync('git', ['clone', repoPath, tmpDir + '/work'], { encoding: 'utf8', stdio: 'pipe' });
        const work = tmpDir + '/work';
        const dirs = ['.channel', '.artifacts', '.sandbox', '.tmp'];
        for (const d of dirs) {
            fs.mkdirSync(path.join(work, d), { recursive: true });
            fs.writeFileSync(path.join(work, d, '.gitkeep'), '');
        }
        fs.writeFileSync(path.join(work, '.channel', 'README.md'), '# Channel: ' + channel + '\n');
        fs.writeFileSync(path.join(work, 'README.md'), '# ' + channel + '\n\nAtrium channel.\n');
        execFileSync('git', ['add', '-A'], { cwd: work, encoding: 'utf8', stdio: 'pipe' });
        execFileSync('git', ['-c', 'user.name=atrium', '-c', 'user.email=atrium@localhost',
            'commit', '-m', 'bootstrap channel structure'], { cwd: work, encoding: 'utf8', stdio: 'pipe' });
        execFileSync('git', ['push', 'origin', 'main'], { cwd: work, encoding: 'utf8', stdio: 'pipe' });
    }
    catch (e) {
        console.error('Channel bootstrap failed (non-fatal):', e.message);
    }
    finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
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
        // Bootstrap standard channel structure (async, non-blocking)
        try { bootstrapChannelStructure(repoPath, channel); } catch (_) { /* best-effort */ }
        ctx.ws.send(JSON.stringify({ type: 'fs:create-repo:result', ok: true, channel, repo }));
        for (const [_bid, info] of connectedBots.entries()) {
            if (info.channels.has(channel) && info.ws.readyState === 1) {
                info.ws.send(JSON.stringify({ type: 'fs:change', channel, repo, action: 'create-repo', author: ctx.botId }));
            }
        }
    }
    catch (e) {
        ctx.ws.send(JSON.stringify({ type: 'fs:create-repo:result', ok: false, error: e.message }));
    }
}
// ——— HTTP Handlers ———
function handleApiRepos(_req, res, url) {
    let channel;
    try {
        channel = validateName(url.searchParams.get('channel') || 'global');
    }
    catch (e) {
        res.writeHead(400, cors);
        res.end(JSON.stringify({ error: e.message }));
        return;
    }
    const channelDir = path.join(REPOS_DIR, channel);
    try {
        const entries = fs.readdirSync(channelDir, { withFileTypes: true });
        const repos = entries.filter(e => e.isDirectory() && e.name.endsWith('.git')).map(e => e.name.replace(/\.git$/, ''));
        res.writeHead(200, cors);
        res.end(JSON.stringify({ channel, repos }));
    }
    catch {
        res.writeHead(200, cors);
        res.end(JSON.stringify({ channel, repos: [] }));
    }
}
function handleApiTree(_req, res, url) {
    try {
        const channel = validateName(url.searchParams.get('channel') || 'global');
        const repo = validateName(url.searchParams.get('repo') || 'shared');
        const ref = validateRef(url.searchParams.get('ref') || 'main');
        const subpath = validatePath((url.searchParams.get('path') || '').replace(/^\//, ''));
        const repoPath = path.join(REPOS_DIR, channel, repo + '.git');
        const treeish = subpath ? `${ref}:${subpath}` : ref;
        const output = git(['ls-tree', treeish], { cwd: repoPath });
        const entries = output.trim().split('\n').filter(Boolean).map(line => {
            const [_mode, type, hash, ...nameParts] = line.split(/\s+/);
            return { name: nameParts.join(' '), type: type === 'tree' ? 'dir' : 'file', hash };
        });
        res.writeHead(200, cors);
        res.end(JSON.stringify({ channel, repo, ref, path: subpath, entries }));
    }
    catch (e) {
        res.writeHead(200, cors);
        res.end(JSON.stringify({ entries: [], error: e.message }));
    }
}
function handleApiFile(_req, res, url) {
    try {
        const channel = validateName(url.searchParams.get('channel') || 'global');
        const repo = validateName(url.searchParams.get('repo') || 'shared');
        const ref = validateRef(url.searchParams.get('ref') || 'main');
        const filePath = validatePath((url.searchParams.get('path') || '').replace(/^\//, ''));
        if (!filePath)
            throw new Error('path required');
        const repoPath = path.join(REPOS_DIR, channel, repo + '.git');
        const content = git(['show', `${ref}:${filePath}`], { cwd: repoPath });
        const hash = git(['rev-parse', `${ref}:${filePath}`], { cwd: repoPath }).trim();
        res.writeHead(200, cors);
        res.end(JSON.stringify({ channel, repo, ref, path: filePath, content, hash }));
    }
    catch (e) {
        res.writeHead(404, cors);
        res.end(JSON.stringify({ error: e.message }));
    }
}
function handleApiLog(_req, res, url) {
    try {
        const channel = validateName(url.searchParams.get('channel') || 'global');
        const repo = validateName(url.searchParams.get('repo') || 'shared');
        const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') || '20') || 20, 1), 100);
        const filePath = validatePath((url.searchParams.get('path') || '').replace(/^\//, ''));
        const repoPath = path.join(REPOS_DIR, channel, repo + '.git');
        const sep = '\x1f';
        const args = ['log', `--format=%H${sep}%an${sep}%s${sep}%aI`, `-${limit}`];
        if (filePath)
            args.push('--', filePath);
        const output = git(args, { cwd: repoPath });
        const entries = output.trim().split('\n').filter(Boolean).map(line => {
            const [hash, author, message, ts] = line.split(sep);
            return { hash, author, message, ts };
        });
        res.writeHead(200, cors);
        res.end(JSON.stringify({ channel, repo, entries }));
    }
    catch (e) {
        res.writeHead(200, cors);
        res.end(JSON.stringify({ entries: [], error: e.message }));
    }
}
function handleApiBranches(_req, res, url) {
    try {
        const channel = validateName(url.searchParams.get('channel') || 'global');
        const repo = validateName(url.searchParams.get('repo') || 'shared');
        const repoPath = path.join(REPOS_DIR, channel, repo + '.git');
        const output = git(['branch', '--format=%(refname:short)'], { cwd: repoPath });
        const branches = output.trim().split('\n').filter(Boolean);
        res.writeHead(200, cors);
        res.end(JSON.stringify({ channel, repo, branches }));
    }
    catch (e) {
        res.writeHead(200, cors);
        res.end(JSON.stringify({ branches: [], error: e.message }));
    }
}
export const gitHandlers = {
    'fs:repos': handleFsRepos,
    'fs:list': handleFsList,
    'fs:read': handleFsRead,
    'fs:log': handleFsLog,
    'fs:create-repo': handleFsCreateRepo,
};
export const gitGetRoutes = {
    '/api/repos': handleApiRepos,
    '/api/tree': handleApiTree,
    '/api/file': handleApiFile,
    '/api/log': handleApiLog,
    '/api/branches': handleApiBranches,
};
//# sourceMappingURL=git.js.map