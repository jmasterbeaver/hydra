/**
 * Input validation for the relay server.
 * All user-supplied values pass through these before touching the filesystem or shell.
 */
/** Validate channel/repo names — alphanumeric, hyphens, underscores only */
export function validateName(name) {
    if (!name || /[^a-zA-Z0-9_-]/.test(name)) {
        throw new Error(`Invalid name: ${name}`);
    }
    return name;
}
/** Validate git ref — allowlist: alphanumeric, slash, dot, hyphen, underscore only */
export function validateRef(ref) {
    if (!ref || ref.includes('..') || ref.startsWith('-')) {
        throw new Error(`Invalid ref: ${ref}`);
    }
    if (!/^[a-zA-Z0-9/._-]+$/.test(ref)) {
        throw new Error(`Invalid ref: ${ref}`);
    }
    return ref;
}
/** Validate file path — no traversal, no absolute paths */
export function validatePath(p) {
    if (!p)
        return '';
    if (p.includes('..') || p.startsWith('/') || /[\0\n\r]/.test(p)) {
        throw new Error(`Invalid path: ${p}`);
    }
    return p;
}
/** Sanitize emoji: max 32 chars, strip control characters and HTML-dangerous chars */
export function sanitizeEmoji(emoji) {
    if (!emoji || typeof emoji !== 'string')
        return null;
    const clean = emoji.replace(/[\x00-\x1f\x7f<>"'&]/g, '').slice(0, 32);
    return clean || null;
}
/** Sanitize color: must be valid hex color */
export function sanitizeColor(color) {
    if (!color || typeof color !== 'string')
        return null;
    if (/^#[0-9a-fA-F]{3,8}$/.test(color))
        return color;
    return null;
}
//# sourceMappingURL=validate.js.map