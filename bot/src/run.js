import { need } from './config.js';
import { telegramFetch } from './proxy.js';
import { createTelegram } from './telegram.js';

/** Connects with TELEGRAM_TOKEN (and TELEGRAM_PROXY), or explains what is wrong and exits. */
export async function connect() {
  const proxy = process.env.TELEGRAM_PROXY?.trim();
  let telegram;
  try {
    telegram = createTelegram(need('TELEGRAM_TOKEN'), telegramFetch(proxy));
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
  const me = await telegram.call('getMe').catch((e) => {
    console.error(
      e.unreachable
        ? proxy
          ? 'ما گدرت أوصل لتلجرام عن طريق البروكسي. تأكد من TELEGRAM_PROXY وإنه شغال، أو جرب غيره.'
          : 'ما گدرت أوصل لتلجرام من هاي الحاسبة. حط بروكسي بـ TELEGRAM_PROXY بملف .env، أو شغل VPN.'
        : 'تلجرام رفض الـ token. انسخه من جديد من @BotFather إلى ملف .env',
    );
    console.error(e.message);
    process.exit(1);
  });
  console.log(`البوت شغال: @${me.username}`);
  return telegram;
}

/** Long polling. `handle` must not throw. `takeOver` ends webhook delivery to another server. */
export async function poll(telegram, handle, { takeOver = false } = {}) {
  // Telegram refuses getUpdates while a webhook is set.
  if (takeOver) await telegram.call('deleteWebhook').catch((e) => console.error(e.message));
  else if ((await telegram.call('getWebhookInfo').catch(() => null))?.url) {
    console.error('هذا البوت شغال على الاستضافة. حتى تشغله على الحاسبة هم، سوي بوت ثاني من @BotFather.');
    process.exit(1);
  }
  let offset = 0;
  for (;;) {
    try {
      const updates = await telegram.call('getUpdates', { offset, timeout: 50 }, 65_000);
      for (const u of updates) {
        offset = u.update_id + 1;
        await handle(u);
      }
    } catch (e) {
      console.error(e.message);
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}
