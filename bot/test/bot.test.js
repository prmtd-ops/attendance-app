import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { parseFile, parseFilename } from '../src/excel.js';
import { createBot } from '../src/bot.js';
import { inspectAll } from '../src/inspect.js';
import { createSite } from '../src/site.js';
import { createTelegram } from '../src/telegram.js';
import { startFakeSite } from './fake-site.js';

const NAME = 'حضور المحاضرة أساسيات البرمجة - 2026-12-08.xlsx';
async function file(rows) {
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet('الحضور').addRows([['ت', 'رقم الملف', 'الاسم', 'الحالة'], ...rows]);
  return Buffer.from(await wb.xlsx.writeBuffer());
}
const ROWS = [[1, '1001', 'طالب أ', 'حاضر'], [2, 1002, 'طالب ب', 'غائب'], [3, '١٠٠٣', 'طالب ج', 'مجاز']];

async function setup(t, { rows = ROWS, token = 'tok1', password = 'pw', ...opts } = {}) {
  const db = await startFakeSite(opts);
  t.after(db.stop);
  const buffer = await file(rows);
  const sent = [];
  const telegram = {
    call: async (m, p) => void (m === 'sendMessage' && sent.push({ text: p.text, buttons: p.reply_markup.keyboard.flat() })),
    send: async (_c, text, buttons) => sent.push({ text, buttons: buttons?.flat() ?? [] }),
    download: async () => buffer,
  };
  let saved = token;
  const session = { load: () => saved, save: (v) => (saved = v) };
  const site = createSite({ credentials: () => ({ email: 'a@b', password }), session, api: db.api });
  const handle = createBot({ telegram, site, allowedIds: new Set([7]) });
  const base = (id) => ({ from: { id }, chat: { id, type: 'private' } });
  const tapData = (data) => handle({ callback_query: { id: 'q', from: { id: 7 }, data, message: base(7) } });
  return {
    db, sent, site, tapData,
    last: () => sent.at(-1),
    doc: (name = NAME, id = 7) => handle({ message: { ...base(id), document: { file_id: 'f', file_name: name, file_size: 9 } } }),
    say: (text) => handle({ message: { ...base(7), text } }),
    tap: (label) => tapData(sent.at(-1).buttons.find((b) => b.text.includes(label)).callback_data),
    states: (id) => [...db.records.get(id).values()],
  };
}

test('filename gives course and date, and rejects impossible dates', () => {
  assert.deepEqual(parseFilename(NAME), { course: 'أساسيات البرمجة', date: '2026-12-08' });
  assert.deepEqual(parseFilename('حضور المحاضرة 2026-12-08.xlsx'), { course: null, date: '2026-12-08' });
  assert.equal(parseFilename('x 2026-13-40.xlsx').date, null);
});

test('reads statuses and reports unusable rows', async () => {
  const r = await parseFile(await file([...ROWS, [4, '1001', 'مكرر', 'حاضر'], [5, '1005', 'طالب د', 'غير مسجل']]), NAME);
  assert.deepEqual(r.students.map((s) => [s.fileNo, s.status]), [['1001', 'present'], ['1002', 'absent'], ['1003', 'excused']]);
  assert.equal(r.problems.length, 2);
});

test('creates one lecture after confirmation, closes its QR, and records each status', async (t) => {
  const b = await setup(t);
  await b.doc();
  assert.equal(b.db.lectures.length, 0);
  const data = b.last().buttons.find((x) => x.text.includes('عملي')).callback_data;
  await Promise.all([b.tapData(data), b.tapData(data)]);
  assert.equal(b.db.lectures.length, 1);
  assert.equal(b.db.lectures[0].lecture_typeid, 2);
  assert.deepEqual(b.db.closed, [b.db.lectures[0].id]);
  assert.deepEqual(b.states(b.db.lectures[0].id), [1, 2, 3, 2]);
  assert.ok(b.sent.some((m) => m.text.includes('تأكدت من الموقع') && m.text.includes('1 طالب بالمحاضرة مو موجودين')));
});

test('fixes an existing lecture where everyone was marked present', async (t) => {
  const b = await setup(t);
  const l = b.db.addLecture('2026-12-08', 1);
  await b.doc();
  await b.tap('عدّل الموجودة');
  assert.equal(b.db.lectures.length, 1);
  assert.deepEqual(b.states(l.id), [1, 2, 3, 1]);
  assert.deepEqual(b.db.closed, []);
});

test('reports students missing from the site, and writes the site ignored', async (t) => {
  const b = await setup(t, { rows: [...ROWS, [4, '9999', 'غريب', 'حاضر']] });
  b.db.ignoreWrites = true;
  await b.doc();
  await b.tap('جديدة (عملي)');
  assert.match(b.last().text, /فرق عن الملف/);
  assert.match(b.last().text, /9999/);
  assert.match(b.last().text, /2 طالب حالتهم/);
});

test('signs in with a code, then continues with the same file', async (t) => {
  const b = await setup(t, { token: null });
  await b.doc();
  assert.match(b.last().text, /رمز التحقق/);
  await b.tap('بريدي');
  assert.match(b.last().text, /بريدك/);
  await b.say('1111');
  assert.match(b.last().text, /ما انقبل/);
  await b.say('٤٣٢١');
  assert.match(b.last().text, /أنشئ المحاضرة/);
});

test('an expired token leads back to sign-in; accounts without a code go straight through', async (t) => {
  const b = await setup(t);
  b.db.expire();
  await b.doc();
  assert.match(b.last().text, /رمز التحقق/);
  const c = await setup(t, { token: null, twoStep: false });
  await c.doc();
  assert.match(c.last().text, /أنشئ المحاضرة/);
});

test('wrong password is reported, not retried', async (t) => {
  const b = await setup(t, { token: null, password: 'bad' });
  await b.doc();
  assert.match(b.last().text, /كلمة المرور غير صحيحة/);
  assert.equal(b.db.calls.length, 1);
});

test('asks for a missing date and course', async (t) => {
  const b = await setup(t);
  await b.doc('ملف.xlsx');
  assert.match(b.last().text, /تاريخ/);
  await b.say('2026-12-15');
  await b.tap('مادة ثانية');
  assert.match(b.last().text, /مادة ثانية[\s\S]*2026-12-15/);
});

test('strangers and cancel never write to the site', async (t) => {
  const b = await setup(t);
  await b.doc(NAME, 99);
  assert.match(b.last().text, /خاص/);
  assert.equal(b.db.calls.length, 0);
  await b.doc();
  await b.tap('إلغاء');
  assert.ok(b.db.calls.every((c) => c.startsWith('GET')));
});

test('the check only reads, and its report has no student data', async (t) => {
  const b = await setup(t);
  b.db.addLecture('2026-12-08', 1);
  const report = await inspectAll(b.site);
  assert.equal(report.courses[0].samples[0].states.present, 4);
  assert.ok(b.db.calls.every((c) => c.startsWith('GET')));
  assert.doesNotMatch(JSON.stringify(report), /طالب|1001|tok1/);
});

test('errors name the failing request and status, without the code in its query', async (t) => {
  const b = await setup(t, { token: null });
  await b.site.login();
  await assert.rejects(b.site.confirm(9, '1111'), (e) => e.step === 'POST users-confirm' && e.status === 400);
});

test('Telegram errors say why, never the token', async () => {
  const fails = (f) => createTelegram('SECRET', f).call('getMe').then(() => null, (e) => e);
  const blocked = await fails(async (url) => {
    throw Object.assign(new TypeError(`fetch failed ${url}`), { cause: { errors: [{ code: 'ETIMEDOUT' }, { code: 'ENETUNREACH' }] } });
  });
  assert.equal(blocked.message, 'Telegram getMe: TypeError ETIMEDOUT ENETUNREACH');
  assert.equal(blocked.unreachable, true);
  const page = await fails(async () => new Response('<html>', { status: 403 }));
  assert.equal(page.unreachable, true);
  const wrong = await fails(async () => Response.json({ ok: false, description: 'Unauthorized' }, { status: 401 }));
  assert.ok(!wrong.unreachable && wrong.message.includes('Unauthorized'));
});

test('files are sent to Telegram as a multipart upload', async () => {
  let got;
  const fake = async (url, init) => ((got = await new Response(init.body, { headers: init.headers }).formData()), Response.json({ ok: true, result: {} }));
  await createTelegram('T', fake).sendFile(7, Buffer.from('abc'), 'ملف.xlsx', 'نص');
  assert.equal(got.get('chat_id'), '7');
  assert.equal(got.get('document').name, 'ملف.xlsx');
  assert.equal(await got.get('document').text(), 'abc');
  await createTelegram('T', fake).setPhoto(Buffer.from('jpg'));
  assert.deepEqual(JSON.parse(got.get('photo')), { type: 'static', photo: 'attach://file' });
  assert.equal(await got.get('file').text(), 'jpg');
});
