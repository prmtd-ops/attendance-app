import { createBot } from './bot.js';
import { createLoginPage } from './login-page.js';
import * as menu from './menu.js';
import { createSite } from './site.js';

/**
 * Many lecturers, one bot. Each approved Telegram user gets a separate conversation and portal
 * session, so one can never act with another's account. `adminId` approves and removes users.
 */
export function createHosted({ telegram, store, adminId, publicUrl, siteOptions = {} }) {
  const people = new Map(); // Telegram id → { site, handle }
  const queues = new Map(); // Telegram id → promise; one user's long upload doesn't hold up the rest
  const login = createLoginPage({ publicUrl, onDone: signedIn });

  const isAdmin = (id) => id === adminId;
  const rowsFor = (id) => (isAdmin(id) ? menu.HOSTED_ADMIN : menu.HOSTED);
  const approved = (id) => isAdmin(id) || Boolean(store.get(id)?.approved);

  function person(id) {
    if (!people.has(id)) {
      const session = {
        load: () => store.loadSecret(id, 'session')?.token ?? null,
        save: (token, userId) =>
          store.saveSecret(id, 'session', token && { token, userId }).catch((e) => console.error(`قاعدة البيانات: ${e.message}`)),
      };
      const site = createSite({ ...siteOptions, session, credentials: () => store.loadSecret(id, 'credentials') });
      const handle = createBot({ telegram, site, allowedIds: new Set([id]), login: loginFor(id), rows: rowsFor(id) });
      people.set(id, { site, handle });
    }
    return people.get(id);
  }

  /** Always replaces what was saved, so signing in without the box ticked also deletes it. */
  async function signedIn(id, credentials) {
    await store.saveSecret(id, 'credentials', credentials);
    void person(id).handle.resume(id);
  }

  const loginFor = (id) => ({
    saved: () => Boolean(store.loadSecret(id, 'credentials')),
    ask: () => sendLogin(id),
    async failed(_chatId, e) {
      // Trying a wrong password again and again could lock the account at the university.
      const wrong = /كلمة المرور غير صحيحة|تغير كلمة المرور/.test(e.message);
      if (!wrong) return telegram.send(id, `ما گدرت أسجل دخولك: ${e.message}\nجرب مرة ثانية بعد شوية.`);
      await store.saveSecret(id, 'credentials', null);
      await telegram.send(id, 'كلمة المرور المحفوظة ما عادت تشتغل، فحذفتها. سجل دخولك من جديد.');
      return sendLogin(id);
    },
  });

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
    const userId = store.loadSecret(id, 'session')?.userId;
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
    if (action === 'ask')
      return telegram.send(adminId, `تريد تحذف ${user.name} وكل بياناته؟`, [[
        { text: 'إي، احذف', callback_data: `admin:no:${id}` },
        { text: 'لا', callback_data: 'account:keep' },
      ]]);
    if (action === 'ok') {
      await store.set(id, { approved: true });
      await telegram.send(adminId, `تمت الموافقة على ${user.name}.`);
      return menu.sendWithMenu(telegram, id, `تمت الموافقة. ابدي بربط حسابك من «${menu.ACCOUNT}».\n\n${menu.HELP_TEXT}`, rowsFor(id));
    }
    await erase(id);
    return telegram.send(adminId, `انحذف ${user.name} وكل بياناته.`);
  }

  function showAccount(id) {
    const linked = Boolean(store.loadSecret(id, 'session'));
    const saved = Boolean(store.loadSecret(id, 'credentials'));
    const lines = [
      linked ? 'حسابك مربوط. إذا انتهى الدخول، أطلبه منك وقت ما تحتاجه.' : 'حسابك مو مربوط بعد.',
      saved ? 'كلمة المرور محفوظة مشفرة، فأطلب منك رمز البريد بس.' : 'كلمة المرور مو محفوظة.',
    ];
    return telegram.send(id, lines.join('\n'), [
      [{ text: linked ? 'تسجيل الدخول من جديد' : 'تسجيل الدخول', callback_data: 'account:login' }],
      ...(saved ? [[{ text: 'حذف كلمة المرور', callback_data: 'account:forget' }]] : []),
      [{ text: 'فك الربط وحذف بياناتي', callback_data: 'account:unlink' }],
    ]);
  }

  const confirmUnlink = (id) =>
    telegram.send(id, `أحذف دخولك وكل بياناتك من البوت؟${isAdmin(id) ? '' : ' إذا رجعت، تحتاج موافقة المسؤول من جديد.'} الحضور المسجل بالموقع ما يتغير.`, [[
      { text: 'إي، احذف', callback_data: 'account:erase' },
      { text: 'لا', callback_data: 'account:keep' },
    ]]);

  const showAdmin = (id) => {
    const others = store.all().filter((u) => !isAdmin(u.id));
    const waiting = others.filter((u) => !u.approved).length;
    return telegram.send(id, `المستخدمين: ${others.length - waiting}\nينتظرون موافقتك: ${waiting}`, [
      [{ text: 'المستخدمين والطلبات', callback_data: 'panel:users' }],
      [{ text: 'فحص الاتصال بالموقع', callback_data: 'panel:status' }],
    ]);
  };

  /** Commands, the account and admin buttons all end up here. undefined: not one of them. */
  function actionOf(id, update) {
    const [kind, name] = (update.callback_query?.data ?? '').split(':');
    if (kind === 'account') return name;
    if (kind === 'panel') return isAdmin(id) ? name : 'keep';
    const text = update.message?.text?.trim() ?? '';
    if (text === menu.ACCOUNT) return 'account';
    if (text === menu.ADMIN && isAdmin(id)) return 'admin';
    const command = text.match(/^\/(\w+)/)?.[1];
    if (['login', 'forget', 'unlink'].includes(command)) return command;
    if (['users', 'status'].includes(command) && isAdmin(id)) return command;
    return undefined;
  }

  async function route(update) {
    const from = (update.message ?? update.callback_query).from;
    const { id } = from;
    const data = update.callback_query?.data ?? '';
    if (data.startsWith('admin:')) return isAdmin(id) ? adminButton(update.callback_query) : undefined;
    if (!approved(id)) return update.message ? requestAccess(from) : undefined;

    const action = actionOf(id, update);
    if (!action) return person(id).handle(update);
    if (update.callback_query)
      await telegram.call('answerCallbackQuery', { callback_query_id: update.callback_query.id }).catch(() => {});
    switch (action) {
      case 'account': return showAccount(id);
      case 'login': return sendLogin(id);
      case 'forget': {
        const had = store.get(id)?.credentials;
        await store.saveSecret(id, 'credentials', null);
        return telegram.send(id, had ? 'انحذفت كلمة المرور. دخولك الحالي يبقى لحد ما ينتهي.' : 'ماكو كلمة مرور محفوظة.');
      }
      case 'unlink': return confirmUnlink(id);
      case 'erase':
        await erase(id);
        return telegram.send(id, 'انفك الربط وانحذفت بياناتك من البوت. حتى ترجع تستخدمه دز أي رسالة.');
      case 'keep': return telegram.send(id, 'تمام، ما تغير شي.');
      case 'admin': return showAdmin(id);
      case 'status': {
        const portal = await person(id).site.ping();
        return telegram.send(id, `البوت شغال.\nموقع الجامعة: ${portal === true ? 'السيرفر يوصله' : `ما يوصله (${portal})`}`);
      }
      case 'users': {
        const others = store.all().filter((u) => !isAdmin(u.id)).sort((a, b) => a.approved - b.approved);
        return telegram.send(id, others.length ? 'اضغط 🗑 حتى تحذف، أو ✔ حتى توافق:' : 'ماكو مستخدمين غيرك.',
          others.slice(0, 40).map((u) => [
            { text: `🗑 ${u.name}`, callback_data: `admin:ask:${u.id}` },
            ...(u.approved ? [] : [{ text: '✔ موافق', callback_data: `admin:ok:${u.id}` }]),
          ]));
      }
    }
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
