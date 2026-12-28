import { randomUUID } from 'node:crypto';
import { buildRegister, buildTemplate, STATUS_WORD, summarize } from './excel.js';
import * as menu from './menu.js';
import { LoginNeeded } from './site.js';

const safeName = (s) => s.replace(/[\\/:*?"<>|]/g, ' ').trim();
const plain = (s) => s.replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/[\u064b-\u0652ـ]/g, '').replace(/\s+/g, ' ').trim();
const KINDS = { [menu.LECTURES]: 'lectures', [menu.TEMPLATE]: 'template', [menu.EXPORT]: 'export', [menu.REPORT]: 'report' };

/** The menu's requests: lectures, template, full register, absence report, and editing one lecture. */
export function createTools({ telegram, site, types, courseTitle, startLogin }) {
  const waiting = new Map(); // chatId → request to answer once signed in
  const edits = new Map(); // chatId → { id, course, lecture, mode: 'student' | 'file', students? }

  /** Runs a request that needs the portal, now or right after signing in. */
  async function read(chatId, request) {
    waiting.set(chatId, request);
    if (!site.loggedIn()) return startLogin(chatId);
    try {
      await request();
    } catch (e) {
      if (!(e instanceof LoginNeeded)) waiting.delete(chatId);
      throw e;
    }
    waiting.delete(chatId);
  }

  const counts = (l) => `حاضر ${l.present}، غائب ${l.absent}${l.excused ? `، مجاز ${l.excused}` : ''}`;
  const newestFirst = async (course) => (await site.lectures(course.id)).sort((a, b) => b.date.localeCompare(a.date));

  /** Every lecture of the course with its students, oldest first. */
  async function collect(chatId, course) {
    const lectures = (await newestFirst(course)).reverse();
    if (!lectures.length) return void (await telegram.send(chatId, `ما عندك محاضرات مسجلة بمادة ${course.name}.`));
    if (lectures.length > 3) await telegram.send(chatId, `دا أجمع حضور ${lectures.length} محاضرة…`);
    for (const l of lectures) l.students = await site.record(l.id);
    return lectures;
  }

  const PER_COURSE = {
    async lectures(chatId, course) {
      const all = await newestFirst(course);
      if (!all.length) return telegram.send(chatId, `${courseTitle(course)}\n\nما عندك محاضرات مسجلة بهاي المادة.`);
      const lines = all.slice(0, 30).map((l) => `• ${l.date} ${types[l.type]}: ${counts(l)}`);
      if (all.length > 30) lines.push(`… وقبلها ${all.length - 30} محاضرة`);
      return telegram.send(chatId, [courseTitle(course), '', ...lines, '', 'اضغط على محاضرة حتى تعدلها:'].join('\n'),
        all.slice(0, 30).map((l) => [{ text: `✏️ ${l.date} ${types[l.type]}`, callback_data: `lecture:${course.id}:${l.id}` }]));
    },
    async template(chatId, course) {
      const students = await site.students(course.id);
      if (!students.length) return telegram.send(chatId, `ما لگيت طلاب بمادة ${course.name}.`);
      // No date in the name: the bot asks for it when the file comes back.
      return telegram.sendFile(chatId, await buildTemplate(students), `حضور المحاضرة ${safeName(course.name)}.xlsx`,
        `${students.length} طالب، وكلهم «غائب». غيّر الحاضرين إلى «حاضر» ودز الملف هنا، وأسألك عن التاريخ.`);
    },
    async export(chatId, course) {
      const lectures = await collect(chatId, course);
      if (!lectures) return;
      return telegram.sendFile(chatId, await buildRegister(lectures), `سجل حضور ${safeName(course.name)}.xlsx`,
        `${lectures.length} محاضرة بملف واحد، ويا مجموع غياب كل طالب. تگدر تعدل عليه وتدزه هنا، والبوت يحدث الموقع.`);
    },
    async report(chatId, course) {
      const lectures = await collect(chatId, course);
      if (!lectures) return;
      const absent = summarize(lectures).filter((s) => s.absent).sort((a, b) => b.absent - a.absent || b.rate - a.rate);
      const lines = absent.slice(0, 40).map((s, i) => `${i + 1}. ${s.name}: غاب ${s.absent} من ${s.total} (${s.rate}%)`);
      if (absent.length > 40) lines.push(`… و${absent.length - 40} طالب بعد. كلهم بملف «${menu.EXPORT}».`);
      return telegram.send(chatId, [
        `غياب ${courseTitle(course)}`, `${lectures.length} محاضرة، و${absent.length} طالب عنده غياب.`, '',
        ...(lines.length ? lines : ['ماكو أي غياب.']),
      ].join('\n'));
    },
  };

  /** Runs one of PER_COURSE for `courseId`, or asks which course when there are several. */
  const perCourse = (chatId, kind, courseId) =>
    read(chatId, async () => {
      const courses = await site.courses();
      const course = courseId ? courses.find((c) => String(c.id) === courseId) : courses.length === 1 ? courses[0] : null;
      if (course) return PER_COURSE[kind](chatId, course);
      if (!courses.length) return telegram.send(chatId, 'ما لگيت أي مادة بحسابك بالموقع.');
      return telegram.send(chatId, 'لأي مادة؟', courses.map((c) => [{ text: courseTitle(c), callback_data: `see:${kind}:${c.id}` }]));
    });

  const openLecture = (chatId, courseId, lectureId) =>
    read(chatId, async () => {
      const course = (await site.courses()).find((c) => String(c.id) === courseId);
      const lecture = course && (await site.lectures(course.id)).find((l) => String(l.id) === lectureId);
      if (!lecture) return telegram.send(chatId, 'هاي المحاضرة ما عادت موجودة.');
      const id = randomUUID().slice(0, 8);
      edits.set(chatId, { id, course, lecture, mode: null });
      return telegram.send(chatId, `${course.name}\n${lecture.date} ${types[lecture.type]}\n${counts(lecture)}\n\nشلون تريد تعدلها؟`, [
        [{ text: 'طالب واحد', callback_data: `edit:${id}:student` }],
        [{ text: 'ملف اكسل لهذا التاريخ', callback_data: `edit:${id}:file` }],
      ]);
    });

  const statusButtons = (edit, s) => [
    Object.entries(STATUS_WORD)
      .filter(([status]) => status !== s.status)
      .map(([status, word]) => ({ text: word, callback_data: `mark:${edit.id}:${s.studentId}:${status}` })),
  ];
  const describe = (edit, s) =>
    `${s.name} (${s.fileNo})\n${edit.lecture.date} ${types[edit.lecture.type]}: ${STATUS_WORD[s.status] ?? 'غير مسجل'}`;

  async function search(chatId, edit, typed) {
    return read(chatId, async () => {
      edit.students = await site.record(edit.lecture.id);
      const words = plain(typed).split(' ');
      const found = edit.students.filter((s) => s.fileNo === typed || words.every((w) => plain(s.name).includes(w)));
      if (!found.length) return telegram.send(chatId, 'ما لگيت طالب بهذا الاسم أو الرقم بهاي المحاضرة. جرب جزء من الاسم.');
      if (found.length === 1) return telegram.send(chatId, `${describe(edit, found[0])}\n\nغيّرها إلى:`, statusButtons(edit, found[0]));
      return telegram.send(chatId, found.length > 10 ? `${found.length} طالب، هذولة أول 10. اكتب اسم أطول إذا مو بيهم:` : 'أي طالب؟',
        found.slice(0, 10).map((s) => [{ text: `${s.name} (${STATUS_WORD[s.status] ?? '؟'})`, callback_data: `pick:${edit.id}:${s.studentId}` }]));
    });
  }

  async function onEditButton(chatId, action, id, value, status) {
    const edit = edits.get(chatId);
    if (!edit || edit.id !== id) return telegram.send(chatId, `هذا الطلب قديم. افتح المحاضرة من «${menu.LECTURES}» مرة ثانية.`);
    if (action === 'edit') {
      if (value !== 'student' && value !== 'file') return;
      edit.mode = value;
      return telegram.send(chatId, value === 'student'
        ? 'اكتب اسم الطالب أو جزء منه، أو رقم ملفه.'
        : `دزلي ملف الاكسل، وأثبته على محاضرة ${edit.lecture.date}. أعرض عليك التغييرات قبل ما أثبت.`);
    }
    const student = edit.students?.find((s) => String(s.studentId) === value);
    if (!student) return;
    if (action === 'pick') return telegram.send(chatId, `${describe(edit, student)}\n\nغيّرها إلى:`, statusButtons(edit, student));
    if (!Object.hasOwn(STATUS_WORD, status ?? '')) return;
    student.status = await site.setStatus(edit.lecture.id, student.studentId, status);
    const ok = student.status === status;
    return telegram.send(chatId, `${ok ? '✅ تم، وتأكدت من الموقع.' : '⚠️ الموقع ما غيّر الحالة.'}\n${describe(edit, student)}\n\nاكتب اسم طالب ثاني، أو اختار من الأزرار.`);
  }

  return {
    /** Answers the request that was waiting for a sign-in. undefined: there was none. */
    resume: (chatId) => (waiting.has(chatId) ? read(chatId, waiting.get(chatId)) : undefined),
    /** Handles a menu button or a student's name. undefined: not for the tools. */
    onText(chatId, typed) {
      if (Object.hasOwn(KINDS, typed)) {
        edits.delete(chatId);
        return perCourse(chatId, KINDS[typed]);
      }
      const edit = edits.get(chatId);
      return edit?.mode === 'student' && typed && !typed.startsWith('/') ? search(chatId, edit, typed) : undefined;
    },
    /** Handles the tools' own buttons. undefined: not one of them. */
    onButton(chatId, data) {
      const [action, a, b, c] = data.split(':');
      if (action === 'see' && Object.hasOwn(PER_COURSE, a)) return perCourse(chatId, a, b);
      if (action === 'lecture') return openLecture(chatId, a, b);
      if (['edit', 'pick', 'mark'].includes(action)) return onEditButton(chatId, action, a, b, c);
      return undefined;
    },
    /** The lecture that the next file is meant for, once. Any other file or button ends the editing. */
    takeTarget(chatId) {
      const edit = edits.get(chatId);
      this.reset(chatId);
      return edit?.mode === 'file' ? edit : null;
    },
    reset(chatId) {
      edits.delete(chatId);
      waiting.delete(chatId);
    },
  };
}
