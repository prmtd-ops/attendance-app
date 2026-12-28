import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createBot } from './src/bot.js';
import { createSite } from './src/site.js';
import { createTelegram } from './src/telegram.js';

const need = (name) => {
  const v = process.env[name]?.trim();
  if (!v) {
    console.error(`ناقص ${name} بملف .env`);
    process.exit(1);
  }
  return v;
};

const SESSION = new URL('./.session', import.meta.url);
const session = {
  load: () => {
    try {
      return readFileSync(SESSION, 'utf8').trim() || null;
    } catch {
      return null;
    }
  },
  save: (token) => (token ? writeFileSync(SESSION, token, { mode: 0o600 }) : rmSync(SESSION, { force: true })),
};

const telegram = createTelegram(need('TELEGRAM_TOKEN'));
const site = createSite({ email: need('UOA_EMAIL'), password: need('UOA_PASSWORD'), session });
// Empty is allowed on first run: the bot then only tells you your Telegram number.
const allowedIds = new Set((process.env.ALLOWED_IDS ?? '').split(',').map(Number).filter(Boolean));
const handle = createBot({ telegram, site, allowedIds });

const me = await telegram.call('getMe').catch((e) => {
  console.error(`ما گدرت أتصل بتلجرام. شيّك النت و TELEGRAM_TOKEN.\n${e.message}`);
  process.exit(1);
});
console.log(`البوت شغال: @${me.username}`);

let offset = 0;
for (;;) {
  try {
    const updates = await telegram.call('getUpdates', { offset, timeout: 50 }, 65_000);
    for (const u of updates) {
      offset = u.update_id + 1;
      await handle(u).catch((e) => console.error(e.message));
    }
  } catch (e) {
    console.error(e.message);
    await new Promise((r) => setTimeout(r, 5000));
  }
}
