import { changesText, countChanges, countStatuses } from './excel.js';
import { differingDates } from './register.js';
import { LoginNeeded } from './site.js';

/** Which site lecture a dated column belongs to: { lecture } to update, {} to create, or { unclear }. */
export function matchLecture(column, columns, lectures) {
  const sameDay = lectures.filter((l) => l.date === column.date);
  const sameType = sameDay.filter((l) => l.type === column.type);
  const siblings = columns.filter((c) => c.date === column.date);
  if (siblings.some((c) => c !== column && c.type === column.type)) return { unclear: true };
  if (sameType.length === 1) return { lecture: sameType[0] };
  if (siblings.length === 1 && sameDay.length === 1) return { lecture: sameDay[0] };
  return !sameDay.length || (siblings.length > 1 && !sameType.length) ? {} : { unclear: true };
}

/** Conversation for a file with a column per date: sheet → choose dates → submit each. */
export function createRegisterFlow({ telegram, site, jobs, types, nameList }) {
  const title = (l) => `${l.date} ${types[l.type]}`;

  function askSheet(chatId, job) {
    if (job.register.length === 1) {
      job.sheet = job.register[0];
      return telegram.send(chatId, `لگيت ${job.sheet.lectures.length} تاريخ بورقة «${job.sheet.name}».`, [
        [{ text: 'كمّل', callback_data: `sheet:${job.id}:0` }],
        [{ text: 'إلغاء', callback_data: `cancel:${job.id}` }],
      ]);
    }
    const differ = differingDates(job.register);
    const lines = ['الملف بيه أكثر من ورقة حضور. أي وحدة أعتمد؟'];
    if (differ.length) lines.push('', `انتبه: الحضور يختلف بين الورقات بهاي التواريخ: ${differ.join('، ')}`);
    return telegram.send(chatId, lines.join('\n'), [
      ...job.register.map((s, i) => [{ text: s.name, callback_data: `sheet:${job.id}:${i}` }]),
      [{ text: 'إلغاء', callback_data: `cancel:${job.id}` }],
    ]);
  }

  const keyboard = (job) => {
    const on = job.dates.filter((d) => d.on).length;
    return [
      ...job.dates.flatMap((d, i) =>
        d.blocked ? [] : [[{ text: `${d.on ? '✅' : '⬜'} ${title(d)}`, callback_data: `date:${job.id}:${i}` }]]),
      ...(on ? [[{ text: `ثبّت المحدد (${on})`, callback_data: `submit:${job.id}` }]] : []),
      [{ text: 'إلغاء', callback_data: `cancel:${job.id}` }],
    ];
  };

  async function showDates(chatId, job, course) {
    const { sheet } = job;
    if (sheet.lectures.some((l) => !l.type && l.students.length) && !job.defaultType)
      return telegram.send(chatId, 'أكو تواريخ ما مكتوب يمها مختبر أو محاضرة. شنو نوعها؟', [
        Object.entries(types).map(([k, label]) => ({ text: label, callback_data: `type:${job.id}:${k}` })),
      ]);

    const columns = sheet.lectures
      .filter((l) => l.students.length)
      .map((l) => ({ ...l, type: l.type ?? job.defaultType }))
      .sort((a, b) => a.date.localeCompare(b.date));
    const lectures = await site.lectures(job.courseId);
    job.dates = columns.map((c) => {
      const { lecture, unclear } = matchLecture(c, columns, lectures);
      const blocked = c.estimated
        ? 'الملف نفسه يگول هذا اليوم «تقديري»، فما أثبته كحضور فعلي'
        : unclear ? 'أكثر من محاضرة بنفس اليوم، دزه بملف وحده' : null;
      return { ...c, lecture, blocked, on: !blocked && !c.uniform && !c.future };
    });

    for (const d of job.dates)
      if (d.lecture && !d.blocked) {
        d.changes = countChanges(await site.record(d.lecture.id), d.students);
        if (!d.changes.total) d.on = false;
      }

    const lines = [`المادة: ${[course.name, course.detail].filter(Boolean).join(' — ')}`, `الورقة: ${sheet.name}`];
    for (const d of job.dates) {
      const n = countStatuses(d.students);
      lines.push('', `📅 ${title(d)}: حاضر ${n.present}، غائب ${n.absent}${n.excused ? `، مجاز ${n.excused}` : ''}`);
      if (d.blocked) lines.push(`⛔ ${d.blocked}`);
      else if (d.lecture) lines.push(`يعدل المحاضرة الموجودة (${types[d.lecture.type]}، ${d.lecture.present} حاضر / ${d.lecture.absent} غائب). ${changesText(d.changes)}`);
      else lines.push('ينشئ محاضرة جديدة');
      if (d.uniform) lines.push('⚠️ كل الطلاب نفس الحالة. حدده بس إذا متأكد.');
      if (d.future) lines.push('⚠️ التاريخ بعده ما جاي.');
      if (d.blank + d.unknown) lines.push(`${d.blank + d.unknown} خانة فارغة أو غير مفهومة ما راح تنرفع`);
    }
    const empty = sheet.lectures.filter((l) => !l.students.length).map((l) => l.date);
    if (empty.length) lines.push('', `بدون حضور، تركتها: ${empty.join('، ')}`);
    if (sheet.problems.length) lines.push('', `${sheet.problems.length} سطر ما ينقري:`, ...sheet.problems.slice(0, 5));
    lines.push('', 'اضغط على التاريخ حتى تحدده أو تلغيه، وبعدها «ثبّت المحدد».');
    return telegram.send(chatId, lines.join('\n'), keyboard(job));
  }

  async function submit(chatId, job) {
    const chosen = job.dates.filter((d) => d.on && !d.blocked);
    if (!chosen.length) return;
    // Removed before submitting, so a double tap can't create the lectures twice.
    jobs.delete(chatId);
    await telegram.send(chatId, `دا أثبت ${chosen.length} تاريخ…`);
    const lines = [];
    const unmatched = new Map();
    let failed = 0;
    for (const [i, d] of chosen.entries()) {
      try {
        const r = await site.submit({
          lectureId: d.lecture?.id ?? null, courseId: job.courseId, date: d.date,
          type: d.lecture?.type ?? d.type, students: d.students,
        });
        for (const s of r.unmatched) unmatched.set(s.fileNo, s);
        lines.push(`${r.wrong.length ? '⚠️' : '✅'} ${title(d)}: حاضر ${r.present}، غائب ${r.absent}، مجاز ${r.excused}`);
        if (r.wrong.length) lines.push(`${r.wrong.length} طالب حالتهم بالموقع غير الملف`);
        if (r.notInFile) lines.push(`${r.notInFile} طالب بالمحاضرة مو موجودين بالملف، وما غيرت حالتهم`);
        if (r.sessionOpen) lines.push('جلسة الـ QR بقت مفتوحة، أغلقها من الموقع');
      } catch (e) {
        failed++;
        lines.push(`❌ ${title(d)}: ${e.message}`);
        if (e instanceof LoginNeeded) {
          const rest = chosen.slice(i + 1);
          if (rest.length) lines.push(`ما وصلت لهاي التواريخ: ${rest.map((x) => x.date).join('، ')}`);
          break;
        }
      }
    }
    if (unmatched.size) lines.push('', `${unmatched.size} طالب بالملف مو موجودين بالموقع:`, nameList([...unmatched.values()]));
    if (failed) lines.push('', 'دز الملف مرة ثانية حتى تكمل الباقي. المحاضرات اللي انشأت تطلع «موجودة» وما تتكرر.');
    return telegram.send(chatId, ['بالموقع هسه:', ...lines].join('\n'));
  }

  async function onButton(chatId, job, action, value, message, advance) {
    if (action === 'sheet' && job.register[value]) {
      job.sheet = job.register[value];
      delete job.dates;
      return advance();
    }
    if (action === 'type' && Object.hasOwn(types, value)) {
      job.defaultType = value;
      return advance();
    }
    if (action === 'date' && job.dates?.[value] && !job.dates[value].blocked) {
      job.dates[value].on = !job.dates[value].on;
      return telegram.call('editMessageReplyMarkup', {
        chat_id: chatId, message_id: message.message_id, reply_markup: { inline_keyboard: keyboard(job) },
      });
    }
    if (action === 'submit' && job.dates) return submit(chatId, job);
  }

  return { askSheet, showDates, onButton };
}
