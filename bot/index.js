// One lecturer, on their own computer, with the account in .env.
import { createBot } from './src/bot.js';
import { need, session } from './src/config.js';
import { connect, poll } from './src/run.js';
import { createSite } from './src/site.js';

const account = { email: need('UOA_EMAIL'), password: need('UOA_PASSWORD') };
const site = createSite({ credentials: () => account, session });
// Empty is allowed on first run: the bot then only tells you your Telegram number.
const allowedIds = new Set((process.env.ALLOWED_IDS ?? '').split(',').map(Number).filter(Boolean));
const telegram = await connect();
const handle = createBot({ telegram, site, allowedIds });
await poll(telegram, (u) => handle(u).catch((e) => console.error(e.message)));
