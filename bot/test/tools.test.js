import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { createBot } from '../src/bot.js';
import { countChanges, parseFile, summarize } from '../src/excel.js';
import * as menu from '../src/menu.js';
import { createSite } from '../src/site.js';
import { startFakeSite } from './fake-site.js';

async function template(statuses) {
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet('الحضور').addRows([['ت', 'رقم الملف', 'الاسم', 'الحالة'], ...statuses.map((s, i) => [i + 1, String(1001 + i), `طالب ${i + 1}`, s])]);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

async function setup(t) {
  const db = await startFakeSite();
  t.after(db.stop);
  const sent = [];
  const b = { db, sent };
  const telegram = {
    call: async (m, p) => void (m === 'sendMessage' && sent.push({ text: p.text, buttons: [] })),
    send: async (_c, text, buttons) => sent.push({ text, buttons: buttons?.flat() ?? [] }),
    sendFile: async (_c, buffer, name, text) => sent.push({ text, name, buffer, buttons: [] }),
    download: async () => b.file,
  };
  const site = createSite({ credentials: () => ({ email: 'a@b', password: 'pw' }), session: { load: () => 'tok1', save() {} }, api: db.api });
  const handle = createBot({ telegram, site, allowedIds: new Set([7]) });
  const base = { from: { id: 7 }, chat: { id: 7, type: 'private' } };
  b.last = () => sent.at(-1);
  b.say = (text) => handle({ message: { ...base, text } });
  b.tapData = (data) => handle({ callback_query: { id: 'q', from: { id: 7 }, data, message: base } });
  b.tap = (label) => b.tapData(b.last().buttons.find((x) => x.text.includes(label)).callback_data);
  b.upload = (file, name) => ((b.file = file), handle({ message: { ...base, document: { file_id: 'f', file_name: name, file_size: 9 } } }));
  b.states = (l) => [...db.records.get(l.id).values()];
  b.writes = () => db.calls.filter((c) => /^(PUT|DELETE)|POST lectures/.test(c));
  return b;
}

test('the full register comes back as a file that updates the same lectures', async (t) => {
  const b = await setup(t);
  const [one, two] = [b.db.addLecture('2026-12-03', 1), b.db.addLecture('2026-12-08', 2)];
  await b.say(menu.EXPORT);
  await b.tap('أساسيات');
  const { buffer, name } = b.last();
  const { register, course } = await parseFile(buffer, name);
  assert.equal(course, 'أساسيات البرمجة');
  assert.deepEqual(register[0].lectures.map((l) => [l.date, l.type, l.students.length]), [['2026-12-03', 'practical', 4], ['2026-12-08', 'practical', 4]]);

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  wb.worksheets[0].getCell('D2').value = 'غائب';
  await b.upload(Buffer.from(await wb.xlsx.writeBuffer()), name);
  await b.tap('كمّل');
  assert.match(b.last().text, /تتغير حالة 1 طالب: 1 إلى غائب/);
  assert.match(b.last().text, /ما يتغير شي/);
  assert.equal(b.writes().length, 0);
  await b.tap('ثبّت');
  assert.equal(b.db.lectures.length, 2);
  assert.equal(b.states(one).filter((s) => s === 2).length, 1);
  assert.deepEqual(b.states(two), [2, 2, 2, 2]);
});

test('absence report puts the most absent first and counts only recorded days', async (t) => {
  const b = await setup(t);
  b.db.addLecture('2026-12-03', 1);
  const l = b.db.addLecture('2026-12-08', 1);
  b.db.records.get(l.id).set(503, 2);
  await b.say(menu.REPORT);
  await b.tap('أساسيات');
  assert.match(b.last().text, /1 طالب عنده غياب[^]*1\. طالب 3: غاب 1 من 2 \(50%\)/);
  const [s] = summarize([{ students: [{ fileNo: '1', name: 'أ', status: null }] }, { students: [{ fileNo: '1', name: 'أ', status: 'absent' }] }]);
  assert.deepEqual([s.total, s.absent, s.rate], [1, 1, 100]);
});

test('changes one student in a chosen lecture, and nobody else', async (t) => {
  const b = await setup(t);
  const l = b.db.addLecture('2026-12-08', 1);
  await b.say(menu.LECTURES);
  await b.tap('أساسيات');
  await b.tap('2026-12-08');
  await b.tap('طالب واحد');
  await b.say('طالب');
  assert.equal(b.last().buttons.length, 4);
  await b.say('1002');
  assert.match(b.last().text, /طالب 2/);
  assert.equal(b.writes().length, 0);
  await b.tap('غائب');
  assert.match(b.last().text, /✅[^]*غائب/);
  assert.deepEqual(b.states(l), [1, 2, 1, 1]);
  b.db.ignoreWrites = true;
  await b.say('طالب 1');
  await b.tap('مجاز');
  assert.match(b.last().text, /⚠️ الموقع ما غيّر/);
});

test('a file for a chosen lecture goes there, whatever date its name says, after showing the changes', async (t) => {
  const b = await setup(t);
  const l = b.db.addLecture('2026-12-08', 1);
  await b.say(menu.LECTURES);
  await b.tap('أساسيات');
  await b.tap('2026-12-08');
  await b.tap('ملف اكسل');
  const file = await template(['حاضر', 'غائب', 'غائب', 'مجاز']);
  await b.upload(file, 'حضور المحاضرة أساسيات البرمجة - 2026-12-01.xlsx');
  assert.match(b.last().text, /تاريخ ثاني: 2026-12-01[^]*تتغير حالة 3 طالب: 2 إلى غائب، 1 إلى مجاز/);
  assert.ok(!b.last().buttons.some((x) => x.text.includes('جديدة')));
  await b.tap('عدّل');
  assert.deepEqual(b.states(l), [1, 2, 2, 3]);
  // The next file is an ordinary one again.
  await b.upload(file, 'حضور المحاضرة أساسيات البرمجة - 2026-12-01.xlsx');
  assert.ok(b.last().buttons.some((x) => x.text.includes('جديدة')));
});

test('a file without a date asks for it, and the date can be changed before confirming', async (t) => {
  const b = await setup(t);
  await b.upload(await template(['حاضر', 'غائب', 'غائب', 'غائب']), 'حضور المحاضرة أساسيات البرمجة.xlsx');
  assert.match(b.last().text, /شنو تاريخ/);
  await b.say('2026/12/08');
  assert.match(b.last().text, /التاريخ: 2026-12-08/);
  await b.tap('غيّر التاريخ');
  await b.say('2026-12-10');
  assert.match(b.last().text, /التاريخ: 2026-12-10/);
  assert.equal(b.writes().length, 0);
});

test('an expired session in the middle of a request continues after the code', async (t) => {
  const b = await setup(t);
  b.db.addLecture('2026-12-08', 1);
  assert.equal(countChanges([{ fileNo: '1', status: 'present' }], [{ fileNo: '1', status: 'present' }, { fileNo: '9', status: 'absent' }]).total, 0);
  b.db.expire();
  await b.say(menu.LECTURES);
  assert.match(b.last().text, /رمز التحقق/);
  await b.say('4321');
  assert.match(b.last().text, /لأي مادة/);
});
