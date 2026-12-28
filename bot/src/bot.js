import { randomUUID } from 'node:crypto';
import { changesText, countChanges, countStatuses, parseFile, validDate } from './excel.js';
import * as menu from './menu.js';
import { createRegisterFlow } from './register-flow.js';
import { headerDate } from './register.js';
import { LoginNeeded } from './site.js';
import { createTools } from './tools.js';

const MAX_BYTES = 5 * 1024 * 1024;
const TYPES = { practical: 'عملي', theory: 'نظري' };
const courseTitle = (c) => [c.name, c.detail].filter(Boolean).join(' — ');
// Dates in Iraq (UTC+3), whatever the server's clock is set to.
const dayInIraq = (daysAgo) => new Date(Date.now() + 3 * 3_600_000 - daysAgo * 86_400_000).toISOString().slice(0, 10);
const nameList = (students) =>
  students.slice(0, 15).map((s) => `• ${s.name || s.fileNo} (${s.fileNo})`).join('\n') +
  (students.length > 15 ? '\n…' : '');

/**
 * Conversation logic: file → date → sign-in → course → confirmation → submit.
 * `login`, for the hosted bot, is { saved(): boolean, ask(chatId), failed(chatId, error) }: without a
 * saved password it asks for a sign-in elsewhere, and it handles a saved one that stopped working.
 * `rows` is the button menu.
 */
export function createBot({ telegram, site, allowedIds, login, rows = menu.BASIC }) {
  const jobs = new Map(); // chatId → job waiting for an answer
  const codes = new Map(); // chatId → site user id waiting for a verification code
  const register = createRegisterFlow({ telegram, site, jobs, types: TYPES, nameList });

  const showMenu = (chatId, text) => menu.sendWithMenu(telegram, chatId, text, rows);

  const tools = createTools({ telegram, site, types: TYPES, courseTitle, startLogin: (chatId) => startLogin(chatId) });

  /** Asks for the next missing piece of the job, or for confirmation. */
  async function advance(chatId) {
    const resumed = site.loggedIn() ? tools.resume(chatId) : undefined;
    if (resumed) return resumed;
    const job = jobs.get(chatId);
    if (!job) return showMenu(chatId, 'دخلت للموقع. دزلي ملف الاكسل، أو اختار من الأزرار.');
    if (job.register && !job.sheet) return register.askSheet(chatId, job);
    if (!job.register && !job.date) return telegram.send(chatId, 'شنو تاريخ المحاضرة؟ اختار، أو اكتبه هيچ: 8/12', [
      ['اليوم', 'البارحة'].map((label, ago) => ({ text: `${label} (${dayInIraq(ago)})`, callback_data: `day:${job.id}:${dayInIraq(ago)}` })),
      [{ text: 'إلغاء', callback_data: `cancel:${job.id}` }],
    ]);
    if (!site.loggedIn()) return startLogin(chatId);

    job.courses ??= await site.courses();
    if (!job.courseId) {
      if (!job.courses.length) return telegram.send(chatId, 'ما لگيت أي مادة بحسابك بالموقع.');
      const same = job.courses.filter((c) => c.name === job.course);
      if (same.length !== 1) {
        const offer = same.length ? same : job.courses;
        return telegram.send(chatId, 'لأي مادة هذا الملف؟', offer.map((c) => [
          { text: courseTitle(c), callback_data: `course:${job.id}:${c.id}` },
        ]));
      }
      job.courseId = same[0].id;
    }

    const course = job.courses.find((c) => c.id === job.courseId);
    if (job.register) return register.showDates(chatId, job, course);
    job.existing = (await site.lectures(job.courseId)).filter((l) => (job.targetId ? l.id === job.targetId : l.date === job.date));
    if (job.targetId && !job.existing.length) return telegram.send(chatId, 'هاي المحاضرة ما عادت موجودة بالموقع.');
    const n = countStatuses(job.students);
    const lines = [
      `المادة: ${courseTitle(course)}`,
      `التاريخ: ${job.date}`,
      `بالملف: حاضر ${n.present}، غائب ${n.absent}، مجاز ${n.excused}`,
    ];
    if (job.problems.length) {
      lines.push('', `${job.problems.length} سطر ما راح ينرفع:`, ...job.problems.slice(0, 10));
      if (job.problems.length > 10) lines.push('…');
    }
    if (job.students.length > 1 && [n.present, n.absent, n.excused].includes(job.students.length))
      lines.push('', '⚠️ كل الطلاب نفس الحالة. تأكد إن هذا الملف الصحيح.');
    if (job.fileDate) lines.push('', `⚠️ اسم الملف بيه تاريخ ثاني: ${job.fileDate}`);
    for (const l of job.existing)
      lines.push('', `الموجودة (${TYPES[l.type]}): ${changesText(countChanges(await site.record(l.id), job.students))}`);
    if (job.targetId) lines.push('', 'أثبت التعديل؟');
    else if (job.existing.length) lines.push('', 'أكو محاضرة بنفس اليوم. تريد أعدل حضورها لو أنشئ وحدة جديدة؟');
    else lines.push('', 'أنشئ المحاضرة وأثبت الحضور؟');
    return telegram.send(chatId, lines.join('\n'), [
      ...job.existing.map((l) => [{
        text: `عدّل الموجودة (${TYPES[l.type]}، ${l.present} حاضر / ${l.absent} غائب)`,
        callback_data: `update:${job.id}:${l.id}`,
      }]),
      ...(job.targetId ? [] : [
        Object.entries(TYPES).map(([k, label]) => ({ text: `محاضرة جديدة (${label})`, callback_data: `new:${job.id}:${k}` })),
        [{ text: 'غيّر التاريخ', callback_data: `redate:${job.id}` }],
      ]),
      [{ text: 'إلغاء', callback_data: `cancel:${job.id}` }],
    ]);
  }

  async function startLogin(chatId, via) {
    if (login && !login.saved()) return login.ask(chatId);
    codes.delete(chatId);
    let step;
    try {
      step = await site.login(via);
    } catch (e) {
      if (login) return login.failed(chatId, e);
      throw e;
    }
    if (!step) return advance(chatId);
    codes.set(chatId, step.userId);
    return step.via === 'app'
      ? telegram.send(chatId, 'انتهى دخولك بالموقع، ويريد رمز التحقق. اكتب هنا الرمز اللي يطلعلك بتطبيق الجامعة.', [
          [{ text: 'أرسل الرمز إلى بريدي', callback_data: 'email' }],
        ])
      : telegram.send(chatId, 'انتهى دخولك بالموقع. وصلك رمز التحقق على بريدك الجامعي، اكتبه هنا.');
  }

  async function onDocument(chatId, doc) {
    if (!/\.xlsx$/i.test(doc.file_name ?? '')) return telegram.send(chatId, 'دزلي ملف Excel بصيغة xlsx.');
    if (doc.file_size > MAX_BYTES) return telegram.send(chatId, 'الملف أكبر من 5 ميگا.');
    jobs.delete(chatId);
    const target = tools.takeTarget(chatId);
    let job;
    try {
      job = await parseFile(await telegram.download(doc.file_id), doc.file_name);
    } catch (e) {
      return telegram.send(chatId, `ما گدرت أقرأ الملف: ${e.message}`);
    }
    if (!job.register && !job.students.length) return telegram.send(chatId, 'الملف ما بيه أي طالب حالته حاضر أو غائب أو مجاز.');
    if (target && !job.register) {
      const { course, lecture } = target;
      Object.assign(job, { courseId: course.id, targetId: lecture.id, fileDate: job.date !== lecture.date ? job.date : null, date: lecture.date });
    }
    jobs.set(chatId, { ...job, id: randomUUID().slice(0, 8) });
    return advance(chatId);
  }

  async function onButton(chatId, query) {
    await telegram.call('answerCallbackQuery', { callback_query_id: query.id }).catch(() => {});
    const [action, id, value] = (query.data ?? '').split(':');
    if (action === 'email') return codes.has(chatId) ? startLogin(chatId, 'email') : undefined;

    const handled = tools.onButton(chatId, query.data ?? '');
    if (handled) return handled;

    const job = jobs.get(chatId);
    if (!job || job.id !== id) return telegram.send(chatId, 'هذا الطلب قديم. دز الملف مرة ثانية.');
    if (action === 'cancel') {
      jobs.delete(chatId);
      return telegram.send(chatId, 'انلغى، وما تغير شي بالموقع.');
    }
    if (action === 'redate' && !job.register && !job.targetId) {
      job.date = null;
      return advance(chatId);
    }
    if (action === 'day') {
      if (!job.register && validDate(value)) job.date = value;
      return advance(chatId);
    }
    if (action === 'course') {
      const course = job.courses?.find((c) => String(c.id) === value);
      if (!course) return;
      job.courseId = course.id;
      return advance(chatId);
    }
    if (job.register) return register.onButton(chatId, job, action, value, query.message, () => advance(chatId));
    if (!job.existing) return;
    const lecture = action === 'update' ? job.existing.find((l) => String(l.id) === value) : null;
    if (action === 'update' ? !lecture : !(action === 'new' && Object.hasOwn(TYPES, value))) return;

    // Removed before submitting, so a double tap can't create two lectures.
    jobs.delete(chatId);
    await telegram.send(chatId, 'دا أثبت الحضور…');
    let r;
    try {
      r = await site.submit({ ...job, lectureId: lecture?.id ?? null, type: lecture?.type ?? value });
    } catch (e) {
      return telegram.send(
        chatId,
        `صار خطأ: ${e.message}\nالمحاضرة ممكن تكون انشأت. دز الملف مرة ثانية، وإذا طلعت لك «عدّل الموجودة» اختارها.`,
      );
    }
    return telegram.send(chatId, report(r));
  }

  function report(r) {
    const ok = !r.wrong.length && !r.unmatched.length;
    const lines = [
      ok ? 'تم تثبيت الحضور، وتأكدت من الموقع.' : 'انحفظ الحضور، بس أكو فرق عن الملف.',
      `بالموقع هسه: حاضر ${r.present}، غائب ${r.absent}، مجاز ${r.excused}`,
    ];
    if (r.wrong.length) lines.push('', `${r.wrong.length} طالب حالتهم بالموقع غير الملف:`, nameList(r.wrong));
    if (r.unmatched.length) lines.push('', `${r.unmatched.length} طالب مو موجودين بالمحاضرة:`, nameList(r.unmatched));
    if (r.notInFile) lines.push('', `${r.notInFile} طالب بالمحاضرة مو موجودين بالملف، وما غيرت حالتهم.`);
    if (r.sessionOpen) lines.push('', 'ما گدرت أغلق جلسة الـ QR. أغلقها من الموقع حتى محد يسجل بيها.');
    return lines.join('\n');
  }

  async function route(update, chatId) {
    if (update.callback_query) return onButton(chatId, update.callback_query);
    const msg = update.message;
    if (msg.document) return onDocument(chatId, msg.document);
    const typed = (msg.text ?? '').trim();
    if (typed === menu.UPLOAD) {
      tools.reset(chatId);
      return showMenu(chatId, `دزلي ملف الاكسل هنا. إذا ما عندك ملف، اضغط «${menu.TEMPLATE}».`);
    }
    if (typed === menu.HELP || /^\/(start|help)\b/.test(typed)) return showMenu(chatId, menu.HELP_TEXT);
    if (codes.has(chatId) && /^[\p{Nd}A-Za-z]{4,10}$/u.test(typed)) {
      const code = typed.replace(/[٠-٩]/g, (d) => d.charCodeAt(0) - 0x660);
      try {
        await site.confirm(codes.get(chatId), code);
      } catch (e) {
        return telegram.send(chatId, `الرمز ما انقبل: ${e.message}\nاكتبه مرة ثانية، أو اطلب رمز جديد.`, [
          [{ text: 'أرسل رمز جديد إلى بريدي', callback_data: 'email' }],
        ]);
      }
      codes.delete(chatId);
      return advance(chatId);
    }
    const job = jobs.get(chatId);
    const date = job && !job.register && !job.date ? headerDate(typed, new Date()) : null;
    if (date) {
      job.date = date;
      return advance(chatId);
    }
    const handled = tools.onText(chatId, typed);
    if (handled) return handled;
    return showMenu(chatId, 'دزلي ملف الاكسل مال المحاضرة، أو اختار من الأزرار.');
  }

  async function handleUpdate(update) {
    const msg = update.message ?? update.callback_query?.message;
    const from = (update.message ?? update.callback_query)?.from;
    if (!msg || !from || msg.chat.type !== 'private') return;
    const chatId = msg.chat.id;
    if (!allowedIds.has(from.id)) {
      if (update.message) await telegram.send(chatId, `هذا البوت خاص. رقمك بتلجرام: ${from.id}`);
      return;
    }
    try {
      await route(update, chatId);
    } catch (e) {
      // The token can expire between steps; sign in again and carry on with the same file.
      if (e instanceof LoginNeeded) {
        try {
          return await startLogin(chatId);
        } catch (e2) {
          e = e2;
        }
      }
      await telegram.send(chatId, `صار خطأ: ${e.message}`);
    }
  }
  /** Carries on with the waiting file after a sign-in that happened elsewhere. */
  handleUpdate.resume = (chatId) => advance(chatId).catch((e) => telegram.send(chatId, `صار خطأ: ${e.message}`));
  return handleUpdate;
}
