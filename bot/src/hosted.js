import { createBot } from './bot.js';
import { createLoginPage } from './login-page.js';
import { createSite } from './site.js';

const HELP = [
  'دزلي ملف الاكسل مال المحاضرة، وأني أثبت الحضور بحسابك بموقع الجامعة.',
  '',
  '/login ربط حسابك أو تبديله',
  '/unlink فك الربط وحذف كل بياناتك من البوت',
].join('\n');

/**
 * Many lecturers, one bot. Each approved Telegram user gets a separate conversation and portal
 * session, so one can never act with another's account. `adminId` approves and removes users.
 */
export function createHosted({ telegram, store, adminId, publicUrl, siteOptions = {} }) {
  const people = new Map(); // Telegram id → { site, handle }
  const queues = new Map(); // Telegram id → promise; one user's long upload doesn't hold up the rest
  const login = createLoginPage({ publicUrl, onDone: (id) => person(id).handle.resume(id) });

  const isAdmin = (id) => id === adminId;
  const approved = (id) => isAdmin(id) || Boolean(store.get(id)?.approved);

  function person(id) {
    if (!people.has(id)) {
      const session = {
        load: () => store.loadSession(id)?.token ?? null,
        save: (token, userId) =>
          store.saveSession(id, token && { token, userId }).catch((e) => console.error(`قاعدة البيانات: ${e.message}`)),
      };
      const site = createSite({ ...siteOptions, session });
      const handle = createBot({ telegram, site, allowedIds: new Set([id]), askLogin: () => sendLogin(id) });
      people.set(id, { site, handle });
    }
    return people.get(id);
  }

  const sendLogin = async (id) => {
    if (isAdmin(id) && !store.get(id)) await store.set(id, { name: 'admin', approved: true });
    return telegram.call('sendMessage', {
      chat_id: id,
      text: 'سجل دخولك بحسابك الجامعي من هذا الرابط. يشتغل مرة وحدة ولمدة 10 دقايق، ولا تدزه لأحد.\nلا تكتب كلمة المرور هنا بالمحادثة.',
      reply_markup: { inline_keyboard: [[{ text: 'تسجيل الدخول', url: login.ticketFor(id, person(id).site) }]] },
    });
  };

  /** Forgets everything about a user, here and on the portal. */
  async function erase(id) {
    login.revoke(id);
    const { site } = person(id);
    const userId = store.loadSession(id)?.userId;
    people.delete(id);
    await site.logout(userId);
    await store.remove(id);
  }

  async function requestAccess(from) {
    if (store.get(from.id)) return telegram.send(from.id, 'طلبك وصل، وننتظر موافقة المسؤول.');
    const name = [from.first_name, from.last_name].filter(Boolean).join(' ').slice(0, 60) || 'بدون اسم';
    await store.set(from.id, { name, approved: false });
    await telegram.send(adminId, `طلب استخدام البوت:\n${name}${from.username ? ` (@${from.username})` : ''}\nرقمه: ${from.id}`, [[
      { text: 'موافق', callback_data: `admin:ok:${from.id}` },
      { text: 'رفض', callback_data: `admin:no:${from.id}` },
    ]]);
    return telegram.send(from.id, 'هذا البوت لتدريسيي الجامعة. دزيت طلبك للمسؤول، وأخبرك من يوافق.');
  }

  async function adminButton(query) {
    await telegram.call('answerCallbackQuery', { callback_query_id: query.id }).catch(() => {});
    const [, action, raw] = query.data.split(':');
    const id = Number(raw);
    const user = store.get(id);
    if (!user || isAdmin(id)) return telegram.send(adminId, 'هذا المستخدم مو موجود.');
    if (action === 'ok') {
      await store.set(id, { approved: true });
      await telegram.send(adminId, `تمت الموافقة على ${user.name}.`);
      return telegram.send(id, `تمت الموافقة.\n\n${HELP}`);
    }
    await erase(id);
    return telegram.send(adminId, `انحذف ${user.name} وكل بياناته.`);
  }

  async function route(update) {
    const from = (update.message ?? update.callback_query).from;
    const { id } = from;
    const data = update.callback_query?.data ?? '';
    if (data.startsWith('admin:')) return isAdmin(id) ? adminButton(update.callback_query) : undefined;
    if (!approved(id)) return update.message ? requestAccess(from) : undefined;

    const command = update.message?.text?.trim().match(/^\/(\w+)/)?.[1];
    if (command === 'start' || command === 'help') return telegram.send(id, isAdmin(id) ? `${HELP}\n/users المستخدمين\n/status فحص الاتصال بموقع الجامعة` : HELP);
    if (command === 'login') return sendLogin(id);
    if (command === 'unlink') {
      await erase(id);
      return telegram.send(id, 'انفك الربط وانحذفت بياناتك من البوت. حتى ترجع تستخدمه دز أي رسالة.');
    }
    if (command === 'status' && isAdmin(id)) {
      const portal = await person(id).site.ping();
      return telegram.send(id, `البوت شغال.\nموقع الجامعة: ${portal === true ? 'السيرفر يوصله' : `ما يوصله (${portal})`}`);
    }
    if (command === 'users' && isAdmin(id)) {
      const others = store.all().filter((u) => !isAdmin(u.id));
      return telegram.send(id, others.length ? 'اضغط على الاسم حتى تحذفه، أو ✔ حتى توافق عليه:' : 'ماكو مستخدمين غيرك.',
        others.slice(0, 40).map((u) => [
          { text: `🗑 ${u.name}`, callback_data: `admin:no:${u.id}` },
          ...(u.approved ? [] : [{ text: '✔ موافق', callback_data: `admin:ok:${u.id}` }]),
        ]));
    }
    return person(id).handle(update);
  }

  function handleUpdate(update) {
    const source = update.message ?? update.callback_query;
    const chat = update.message?.chat ?? update.callback_query?.message?.chat;
    if (!source?.from || chat?.type !== 'private') return Promise.resolve();
    const { id } = source.from;
    const next = (queues.get(id) ?? Promise.resolve())
      .then(() => route(update))
      .catch((e) => {
        console.error(e.message);
        return telegram.send(id, 'صار خطأ بالبوت وما كمل طلبك. جرب مرة ثانية بعد شوية.').catch(() => {});
      })
      .finally(() => queues.get(id) === next && queues.delete(id));
    queues.set(id, next);
    return next;
  }

  return { handleUpdate, respond: login.respond };
}
