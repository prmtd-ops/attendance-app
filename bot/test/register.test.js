import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { createBot } from '../src/bot.js';
import { parseFile } from '../src/excel.js';
import { headerDate } from '../src/register.js';
import { createSite } from '../src/site.js';
import { startFakeSite } from './fake-site.js';

const NOW = new Date('2026-12-28T12:00:00Z');
const [H, G] = ['حاضر', 'غائب'];
const HEAD = ['التسلسل', 'اسم الطالب', 'الرقم الجامعي', 'الكروب'];

/** Four students; each column is [header, status1..4]. */
const sheet = (cols) => [
  [...HEAD, ...cols.map((c) => c[0])],
  ...[1, 2, 3, 4].map((i) => [i, `طالب ${i}`, String(1000 + i), 'A', ...cols.map((c) => c[i])]),
];
async function book(sheets) {
  const wb = new ExcelJS.Workbook();
  for (const [name, rows] of Object.entries(sheets)) wb.addWorksheet(name).addRows(rows);
  return Buffer.from(await wb.xlsx.writeBuffer());
}
const COLS = [
  ['مختبر 03/12', H, H, G, G],
  ['محاضرة 08/12', H, G, G, G],
  ['محاضرة 09/12 ', H, H, H, G],
  ['محاضرة16\\12', G, G, G, H],
  ['محاضرة 23\\12', H, H, H, H],
  ['مختبر 29\\12', null, null, null, null],
];
const AUDIT = [['اليوم', 'قاعدة التقدير', 'حاضر', 'غائب'], ['محاضرة 09/12 • تقديري', 'x', 3, 1]];

async function setup(t, sheets) {
  const db = await startFakeSite();
  t.after(db.stop);
  const buffer = await book(sheets);
  const sent = [];
  const edits = [];
  const telegram = {
    call: async (m, p) => void (m.startsWith('edit') && edits.push(p.reply_markup.inline_keyboard.flat())),
    send: async (_c, text, buttons) => sent.push({ text, buttons: buttons?.flat() ?? [] }),
    download: async () => buffer,
  };
  const site = createSite({ session: { load: () => 'tok1', save() {} }, api: db.api });
  const handle = createBot({ telegram, site, allowedIds: new Set([7]) });
  const base = { from: { id: 7 }, chat: { id: 7, type: 'private' }, message_id: 1 };
  const last = () => sent.at(-1);
  const tapData = (data) => handle({ callback_query: { id: 'q', from: { id: 7 }, data, message: base } });
  const tap = (label) => tapData(last().buttons.find((b) => b.text.includes(label)).callback_data);
  await handle({ message: { ...base, document: { file_id: 'f', file_name: 'الحضور_المعدل.xlsx', file_size: 9 } } });
  return { db, sent, edits, last, tap, tapData, states: (id) => [...db.records.get(id).values()] };
}

test('header dates: day first, nearest year, real dates kept', () => {
  assert.equal(headerDate('محاضرة16\\12', NOW), '2026-12-16');
  assert.equal(headerDate('مختبر ٠٣/١٢', NOW), '2026-12-03');
  assert.equal(headerDate('مختبر 05/01', NOW), '2027-01-05');
  assert.equal(headerDate('20/12', new Date('2027-01-10')), '2026-12-20');
  assert.equal(headerDate('2026-12-08', NOW), '2026-12-08');
  assert.equal(headerDate('31/02', NOW), null);
  assert.equal(headerDate('الكروب', NOW), null);
});

test('an estimate note applies only to the sheet whose counts it describes', async () => {
  const original = [['محاضرة 09/12', H, H, G, G]];
  const r = await parseFile(await book({ مقترح: sheet(COLS), أصلي: sheet(original), تدقيق: AUDIT }), 'x.xlsx', NOW);
  assert.equal(r.register.length, 2);
  assert.deepEqual(r.register[0].lectures.filter((l) => l.estimated).map((l) => l.date), ['2026-12-09']);
  assert.equal(r.register[1].lectures[0].estimated, false);
});

test('submits only chosen dates; estimated, uniform and empty ones stay out', async (t) => {
  const b = await setup(t, { مقترح: sheet(COLS), تدقيق: AUDIT });
  const old = b.db.addLecture('2026-12-08', 1);
  await b.tap('كمّل');
  await b.tap('أساسيات');
  const { text, buttons } = b.last();
  assert.match(text, /09 نظري[^📅]*⛔/);
  assert.match(text, /23 نظري[^📅]*⚠️ كل الطلاب/);
  assert.match(text, /بدون حضور[^\n]*-12-29/);
  assert.ok(!buttons.some((x) => /-12-(09|29)/.test(x.text)));
  assert.ok(buttons.some((x) => /⬜.*-12-23/.test(x.text)));
  assert.ok(b.db.calls.every((c) => c.startsWith('GET')));

  await b.tap('-12-16');
  assert.ok(b.edits.at(-1).some((x) => x.text === 'ثبّت المحدد (2)'));
  const go = buttons.find((x) => x.text.startsWith('ثبّت')).callback_data;
  await Promise.all([b.tapData(go), b.tapData(go)]);
  assert.deepEqual(b.db.lectures.map((l) => [l.lecture_date.slice(0, 10), l.lecture_typeid]), [['2026-12-08', 2], ['2026-12-03', 2]]);
  assert.deepEqual(b.states(old.id), [1, 2, 2, 2]);
  assert.deepEqual(b.states(b.db.lectures[1].id), [1, 1, 2, 2]);
});

test('asks which sheet, and says where they differ', async (t) => {
  const b = await setup(t, { مقترح: sheet(COLS), أصلي: sheet([['مختبر 03/12', G, G, G, H]]) });
  assert.match(b.last().text, /يختلف[^\n]*2026-12-03/);
  await b.tap('أصلي');
  await b.tap('أساسيات');
  assert.match(b.last().text, /03 عملي: حاضر 1، غائب 3/);
});

test('two lectures already on a day are never guessed between', async (t) => {
  const b = await setup(t, { مقترح: sheet([['محاضرة 08/12', H, G, G, G]]) });
  b.db.addLecture('2026-12-08', 1);
  b.db.addLecture('2026-12-08', 1);
  await b.tap('كمّل');
  await b.tap('أساسيات');
  assert.match(b.last().text, /أكثر من محاضرة/);
  assert.ok(!b.last().buttons.some((x) => x.text.startsWith('ثبّت')));
});

test('a sign-out midway reports what was not reached', async (t) => {
  const b = await setup(t, { مقترح: sheet(COLS.slice(0, 2)) });
  await b.tap('كمّل');
  await b.tap('أساسيات');
  const go = b.last().buttons.find((x) => x.text.startsWith('ثبّت')).callback_data;
  b.db.expire();
  await b.tapData(go);
  assert.match(b.last().text, /ما وصلت[^\n]*2026-12-08/);
  assert.equal(b.db.lectures.length, 0);
});
