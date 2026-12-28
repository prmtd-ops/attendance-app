import { createHmac, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import { IMAGES } from './brand.js';
import { page } from './login-page.js';

const WEBHOOK = '/telegram';
const SECURITY = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex',
  'content-security-policy':
    "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
};

/** The request body, or null when it is over the limit. */
export async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    if ((size += chunk.length) > limit) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export const webhookSecret = (key) => createHmac('sha256', key).update('telegram-webhook').digest('hex');

/** Tells Telegram to send updates to this server. An incoming message then wakes a sleeping host. */
export const useWebhook = (telegram, publicUrl, key) =>
  telegram.call('setWebhook', {
    url: publicUrl + WEBHOOK,
    secret_token: webhookSecret(key),
    allowed_updates: ['message', 'callback_query'],
  });

/** The sign-in page, a health check, and (with `webhookKey`) Telegram's updates. */
export function createWebServer({ respond, handleUpdate, webhookKey }) {
  const secret = webhookKey && Buffer.from(webhookSecret(webhookKey));
  const seen = new Set(); // Telegram repeats an update when the host was slow to wake

  async function webhook(req) {
    const given = Buffer.from(String(req.headers['x-telegram-bot-api-secret-token'] ?? ''));
    if (given.length !== secret.length || !timingSafeEqual(given, secret)) return [403, ''];
    const raw = await readBody(req, 1 << 20);
    if (raw === null) return [413, ''];
    const update = JSON.parse(raw);
    if (!seen.has(update.update_id)) {
      seen.add(update.update_id);
      if (seen.size > 500) seen.delete(seen.values().next().value);
      void handleUpdate(update); // answered at once; the work goes on after
    }
    return [200, ''];
  }

  return http.createServer((req, res) => {
    if (Object.hasOwn(IMAGES, req.url)) {
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400', 'x-content-type-options': 'nosniff' });
      return void res.end(IMAGES[req.url]);
    }
    const answer =
      req.url === '/health' ? Promise.resolve([200, 'ok'])
      : secret && req.method === 'POST' && req.url === WEBHOOK ? webhook(req)
      : respond(req);
    answer
      .catch(() => [500, page('صار خطأ', '<p>ارجع للبوت وجرب مرة ثانية.</p>')])
      .then(([status, body]) => {
        res.writeHead(status, SECURITY);
        res.end(body);
      });
  });
}
