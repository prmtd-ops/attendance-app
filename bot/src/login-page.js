import { randomBytes } from 'node:crypto';
import { CREDIT } from './credit.js';
import { readBody } from './web.js';

const LIFETIME = 10 * 60_000;
const MAX_TRIES = 5;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export const page = (title, body) => `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><link rel="icon" href="/icon.png"><style>
body{font:17px/1.7 system-ui,sans-serif;background:#f4f6f9;color:#1c2733;margin:0;padding:24px 16px}
main{max-width:400px;margin:auto;background:#fff;border:1px solid #d9e0e8;border-radius:12px;padding:22px}
h1{font-size:21px;margin:0 0 8px}label{display:block;margin-top:14px}
input{width:100%;box-sizing:border-box;font:inherit;padding:10px;border:1px solid #9aa7b5;border-radius:8px;direction:ltr}
input[type=checkbox]{width:auto;margin-inline-end:6px}.check{font-size:15px}
button{width:100%;font:inherit;padding:11px;margin-top:18px;border:0;border-radius:8px;background:#14532d;color:#fff}
button.second{background:none;color:#14532d;border:1px solid #14532d;margin-top:10px}
footer{text-align:center;font-size:13px;color:#4a5866;margin-top:18px}footer img{display:block;margin:0 auto 4px;max-width:100%;height:auto}
.note{font-size:15px;color:#4a5866}.error{background:#fdecea;color:#8a1c12;border-radius:8px;padding:8px 12px}
</style></head><body><main><h1>${esc(title)}</h1>${body}</main><footer><img src="/signature.png" width="235" height="80" alt="">${esc(CREDIT)}</footer></body></html>`;

/**
 * Sign-in for hosted users: a one-time link opens a page that passes the password straight to the
 * portal. It is never logged, and is handed to `onDone(userId, credentials)` only when the person
 * ticked the box to save it; otherwise it is gone once the code is confirmed or the link expires.
 */
export function createLoginPage({ publicUrl, onDone, now = Date.now }) {
  const tickets = new Map(); // id → { userId, site, until, tries, busy, step?, credentials? }

  function ticketFor(userId, site) {
    revoke(userId);
    const id = randomBytes(24).toString('base64url');
    tickets.set(id, { userId, site, until: now() + LIFETIME, tries: 0 });
    return `${publicUrl}/login/${id}`;
  }
  function revoke(userId) {
    for (const [id, t] of tickets) if (t.userId === userId || t.until < now()) tickets.delete(id);
  }
  const sweeper = setInterval(() => revoke(null), 60_000);
  sweeper.unref();

  const error = (m) => (m ? `<p class="error" role="alert">${esc(m)}</p>` : '');
  const passwordPage = (m) => page('ربط حسابك ببوت الحضور', `${error(m)}
<p class="note">هذه صفحة بوت الحضور، مو الموقع الرسمي للجامعة. كلمة المرور تنرسل لبوابة الجامعة للدخول بس، وما تنحفظ إلا إذا أشرت على الخيار الأخير.</p>
<form method="post"><label>البريد الجامعي<input name="email" type="email" autocomplete="username" required></label>
<label>كلمة المرور<input name="password" type="password" autocomplete="current-password" required></label>
<label class="check"><input name="save" type="checkbox" value="1"> احفظ كلمة المرور على سيرفر البوت (مشفرة)، حتى يطلب مني رمز البريد بس لما ينتهي الدخول. أگدر أحذفها بأي وقت من زر «حسابي».</label>
<button>دخول</button></form>`);
  const codePage = (t, m) => page('رمز التحقق', `${error(m)}
<p class="note">${t.step.via === 'app' ? 'اكتب الرمز اللي يطلعلك بتطبيق الجامعة.' : 'الموقع أرسل الرمز على بريدك الجامعي.'}</p>
<form method="post"><label>الرمز<input name="code" inputmode="numeric" autocomplete="one-time-code" required></label><button>تأكيد</button></form>
${t.step.via === 'app' ? '<form method="post"><button class="second" name="email_code" value="1">أرسل الرمز إلى بريدي</button></form>' : ''}`);
  const donePage = () => page('تم الربط', '<p>ارجع لتلجرام وكمّل من هناك. تگدر تسد هاي الصفحة.</p>');
  const expiredPage = () => page('الرابط منتهي', '<p>ارجع للبوت واكتب /login حتى يوصلك رابط جديد.</p>');

  async function submit(id, t, form) {
    const finish = async () => {
      const live = tickets.delete(id); // false when access was withdrawn meanwhile
      if (live) await onDone(t.userId, t.save ? t.credentials : null);
      return [200, donePage()];
    };
    if (++t.tries > MAX_TRIES * 2) {
      tickets.delete(id);
      return [410, expiredPage()];
    }
    if (!t.step) {
      const credentials = { email: (form.get('email') ?? '').trim(), password: form.get('password') ?? '' };
      if (!credentials.email || !credentials.password) return [400, passwordPage('اكتب البريد وكلمة المرور.')];
      // Few tries on purpose: more could lock the lecturer's account.
      if ((t.logins = (t.logins ?? 0) + 1) > MAX_TRIES) {
        tickets.delete(id);
        return [410, expiredPage()];
      }
      try {
        t.step = await t.site.login('app', credentials);
      } catch (e) {
        return [400, passwordPage(e.message)];
      }
      t.credentials = credentials;
      t.save = form.has('save');
      if (!t.step) return finish();
      return [200, codePage(t)];
    }
    try {
      if (form.has('email_code')) {
        t.step = await t.site.login('email', t.credentials);
        return t.step ? [200, codePage(t)] : finish();
      }
      const code = (form.get('code') ?? '').trim().replace(/[٠-٩]/g, (d) => d.charCodeAt(0) - 0x660);
      await t.site.confirm(t.step.userId, code);
    } catch (e) {
      return [400, codePage(t, e.message)];
    }
    return finish();
  }

  /** → [status, html] */
  async function respond(req) {
    const id = req.url.match(/^\/login\/([\w-]{32})$/)?.[1];
    if (!id) return [404, page('ماكو هيچ صفحة', '')];
    const t = tickets.get(id);
    if (!t || t.until < now()) {
      tickets.delete(id);
      return [410, expiredPage()];
    }
    if (req.method === 'GET') return [200, t.step ? codePage(t) : passwordPage()];
    if (req.method !== 'POST') return [405, page('طلب غير مقبول', '')];
    const raw = await readBody(req, 4096);
    if (raw === null) return [413, page('طلب غير مقبول', '')];
    if (t.busy) return [409, page('لحظة', '<p>الطلب السابق بعده يشتغل. انتظر شوية وارجع افتح الرابط.</p>')];
    t.busy = true;
    try {
      return await submit(id, t, new URLSearchParams(raw));
    } finally {
      t.busy = false;
    }
  }

  return { respond, ticketFor, revoke };
}
