import { createBot } from './src/bot.js';
import { need, session } from './src/config.js';
import { createSite } from './src/site.js';
import { createTelegram } from './src/telegram.js';

const telegram = createTelegram(need('TELEGRAM_TOKEN'));
const site = createSite({ email: need('UOA_EMAIL'), password: need('UOA_PASSWORD'), session });
// Empty is allowed on first run: the bot then only tells you your Telegram number.
const allowedIds = new Set((process.env.ALLOWED_IDS ?? '').split(',').map(Number).filter(Boolean));
const handle = createBot({ telegram, site, allowedIds });

const me = await telegram.call('getMe').catch((e) => {
  console.error(
    e.unreachable
      ? 'ما گدرت أوصل لتلجرام من هاي الحاسبة. جرب VPN أو نت الموبايل. (المشكلة مو من الـ token)'
      : 'تلجرام رفض الـ token. انسخه من جديد من @BotFather إلى ملف .env',
  );
  console.error(e.message);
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
