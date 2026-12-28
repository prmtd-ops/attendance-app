// Read-only check against the real portal: signs in, reads, writes check-report.txt. Changes nothing.
import { writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { need, session } from './src/config.js';
import { inspectAll } from './src/inspect.js';
import { createSite, LoginNeeded } from './src/site.js';
import { telegramFetch } from './src/proxy.js';
import { createTelegram } from './src/telegram.js';

const account = { email: need('UOA_EMAIL'), password: need('UOA_PASSWORD') };
const site = createSite({ credentials: () => account, session });
const input = createInterface({ input: process.stdin, output: process.stdout });
const report = { time: new Date().toISOString(), node: process.version };

async function signIn() {
  let step = await site.login();
  report.login = step?.via ?? 'no code';
  if (step?.via === 'app') {
    const answer = await input.question('اكتب رمز التحقق من تطبيق الجامعة، أو اضغط Enter حتى يوصلك على بريدك: ');
    if (answer.trim()) return site.confirm(step.userId, answer.trim());
    step = await site.login('email');
  }
  if (step) await site.confirm(step.userId, (await input.question('اكتب رمز التحقق اللي وصل بريدك: ')).trim());
}

try {
  if (!site.loggedIn()) await signIn();
  try {
    Object.assign(report, await inspectAll(site));
  } catch (e) {
    if (!(e instanceof LoginNeeded)) throw e;
    await signIn();
    Object.assign(report, await inspectAll(site));
  }
  console.log(report.error ? `\nالدخول نجح، بس صار خطأ: ${report.error}` : `\nالدخول نجح، ولگيت ${report.courses.length} مادة.`);
} catch (e) {
  Object.assign(report, { error: e.message, step: e.step, status: e.status });
  console.log(`\nصار خطأ: ${e.message}`);
}
if (process.env.TELEGRAM_TOKEN?.trim()) {
  report.telegram = await Promise.resolve()
    .then(() => createTelegram(process.env.TELEGRAM_TOKEN.trim(), telegramFetch(process.env.TELEGRAM_PROXY?.trim())).call('getMe'))
    .then(() => 'ok', (e) => e.message);
}
input.close();
writeFileSync(new URL('./check-report.txt', import.meta.url), JSON.stringify(report, null, 2));
console.log('النتيجة انحفظت بملف check-report.txt. ما تغير أي شي بالموقع.');
