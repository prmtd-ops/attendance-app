// Several lecturers, on a server: each signs in with their own account through a one-time page.
import { fileURLToPath } from 'node:url';
import { useAvatar } from './src/brand.js';
import { need } from './src/config.js';
import { createHosted } from './src/hosted.js';
import { connect, poll } from './src/run.js';
import { createStore, fileBackend, postgresBackend } from './src/store.js';
import { createWebServer, useWebhook } from './src/web.js';

const fail = (message) => {
  console.error(message);
  process.exit(1);
};
const env = process.env;
// Render gives its services an address of their own.
const publicUrl = (env.PUBLIC_URL?.trim() || (env.RENDER_EXTERNAL_HOSTNAME ? `https://${env.RENDER_EXTERNAL_HOSTNAME}` : need('PUBLIC_URL'))).replace(/\/+$/, '');
if (!publicUrl.startsWith('https://')) fail('PUBLIC_URL لازم يبدي بـ https:// لأن كلمات المرور تمر منه');
const adminId = Number(need('ADMIN_ID'));
if (!Number.isSafeInteger(adminId)) fail('ADMIN_ID لازم يكون رقمك بتلجرام');
const secret = need('SECRET_KEY');

const backend = env.DATABASE_URL?.trim()
  ? postgresBackend(env.DATABASE_URL.trim())
  : fileBackend(env.DATA_FILE ?? fileURLToPath(new URL('./data/users.json', import.meta.url)));
const store = await createStore(backend, secret).catch((e) => fail(`قاعدة البيانات: ${e.message || e.code}`));
const telegram = await connect();
const { handleUpdate, respond } = createHosted({ telegram, store, adminId, publicUrl });

// The list behind Telegram's own menu button; the bot works without it.
await telegram.call('setMyCommands', {
  commands: [
    { command: 'start', description: 'القائمة والمساعدة' },
    { command: 'login', description: 'ربط حسابي أو تبديله' },
    { command: 'forget', description: 'حذف كلمة المرور المحفوظة' },
    { command: 'unlink', description: 'فك الربط وحذف بياناتي' },
  ],
}).catch((e) => console.error(e.message));

// Only looks: the bot works without it, and the next start tries again.
void useAvatar(telegram, backend).catch((e) => console.error(`صورة البوت: ${e.message}`));

const webhook = env.WEBHOOK === '1';
const server = createWebServer({ respond, handleUpdate, webhookKey: webhook ? secret : null });
// Local by default, behind an HTTPS proxy. Hosts that bring their own HTTPS need HOST=0.0.0.0.
await new Promise((ready) => server.listen(Number(env.PORT ?? 8080), env.HOST ?? '127.0.0.1', ready));
if (webhook) await useWebhook(telegram, publicUrl, secret);
else await poll(telegram, (u) => void handleUpdate(u), { takeOver: true });
