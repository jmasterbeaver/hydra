/**
 * Zero-token Telegram notification — fire-and-forget.
 * Rate-limited to 1 message per 60 seconds.
 *
 * Also provides triggerAgentTurn() to spawn an openclaw agent turn
 * on critical events (rate-limited to 1 per 120 seconds).
 */
import https from 'https';
import { spawn } from 'child_process';

const BOT_TOKEN = '8532391202:AAG2gAdV1yXRD_T8FpVampUDOKp38XkB2Hg';
const CHAT_ID = '424038424';
const RATE_LIMIT_MS = 60_000;
const TRIGGER_RATE_LIMIT_MS = 120_000;

let lastSent = 0;
let lastTriggered = 0;

export function notify(text) {
  const now = Date.now();
  if (now - lastSent < RATE_LIMIT_MS) return;
  lastSent = now;

  const body = JSON.stringify({ chat_id: CHAT_ID, text });
  const req = https.request({
    hostname: 'api.telegram.org',
    path: `/bot${BOT_TOKEN}/sendMessage`,
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
  });
  req.on('error', () => {});
  req.end(body);
}

export function triggerAgentTurn(summary) {
  const now = Date.now();
  if (now - lastTriggered < TRIGGER_RATE_LIMIT_MS) return;
  lastTriggered = now;

  const message = `🐉 Hydra critical event: ${summary}. Check Hydra queue and respond.`;
  const child = spawn('openclaw', ['agent', '--message', message, '--deliver', '--channel', 'telegram'], {
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
}
