import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import { useAvatar } from '../src/brand.js';
import { createHosted } from '../src/hosted.js';
import { createStore, fileBackend } from '../src/store.js';
import { createWebServer, webhookSecret } from '../src/web.js';
import * as menu from '../src/menu.js';
import { startFakeSite } from './fake-site.js';

const KEY = 'ab'.repeat(32);
const [ADMIN, ONE, TWO] = [1, 101, 102];
const wb = new ExcelJS.Workbook();
wb.addWorksheet('الحضور').addRows([['ت', 'رقم الملف', 'الاسم', 'الحالة'], [1, '1001', 'أ', 'حاضر']]);
const FILE = Buffer.from(await wb.xlsx.writeBuffer());

async function setup(t, opts) {
  const b = {}; // b.file2 replaces the uploaded file
  const db = await startFakeSite(opts);
  const dir = mkdtempSync(join(tmpdir(), 'bot-'));
  const file = join(dir, 'data', 'users.json');
  const sent = [];
  const put = (id, text, buttons) => sent.push({ id, text, buttons: buttons?.flat() ?? [] });
  const telegram = {
    call: async (m, p) => void (m === 'sendMessage' && put(p.chat_id, p.text, p.reply_markup?.inline_keyboard ?? p.reply_markup?.keyboard)),
    send: async (id, text, buttons) => put(id, text, buttons),
    sendFile: async (id, buffer, name, caption) => sent.push({ id, text: caption, buttons: [], buffer, name }),
    download: async () => b.file2 ?? FILE,
  };
  const hosted = createHosted({
    telegram, store: await createStore(fileBackend(file), KEY), adminId: ADMIN, publicUrl: 'https://bot.example', siteOptions: { api: db.api },
  });
  const server = createWebServer({ ...hosted, webhookKey: KEY });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(() => (server.close(), server.closeAllConnections(), db.stop(), rmSync(dir, { recursive: true })));

  const who = (id) => ({ from: { id, first_name: `User${id}` }, chat: { id, type: 'private' } });
  const last = (id) => sent.findLast((m) => m.id === id);
  const say = (id, text) => hosted.handleUpdate({ message: { ...who(id), text } });
  const tapData = (id, data) => hosted.handleUpdate({ callback_query: { id: 'q', from: { id }, data, message: who(id) } });
  const tap = (id, label) => tapData(id, last(id).buttons.find((b) => b.text.includes(label)).callback_data);
  const link = (id) => last(id).buttons.find((b) => b.url)?.url.replace('https://bot.example', base);
  const post = async (url, form) => {
    const res = await fetch(url, { method: 'POST', body: new URLSearchParams(form) });
    return { status: res.status, html: await res.text() };
  };
  const settle = () => new Promise((r) => setTimeout(r, 50));
  const signIn = async (id, email, extra = {}) => {
    await say(id, '/login');
    const url = link(id);
    await post(url, { email, password: 'pw', ...extra });
    const r = await post(url, { code: '4321' });
    await settle();
    return r;
  };
  const admit = async (id) => {
    await say(id, '/start');
    await tap(ADMIN, 'موافق');
  };
  const doc = (id) => hosted.handleUpdate({
    message: { ...who(id), document: { file_id: 'f', file_name: 'حضور المحاضرة أساسيات البرمجة - 2026-12-08.xlsx', file_size: 9 } },
  });
  return Object.assign(b, { db, file, base, sent, last, say, tap, tapData, update: hosted.handleUpdate, link, post, signIn, admit, doc, settle });
}

test('a stranger can do nothing until the admin approves', async (t) => {
  const b = await setup(t);
  await b.doc(ONE);
  assert.match(b.last(ONE).text, /طلبك للمسؤول/);
  await b.tapData(ONE, `admin:ok:${ONE}`);
  await b.say(ONE, '/login');
  assert.equal(b.link(ONE), undefined);
  await b.tap(ADMIN, 'موافق');
  await b.say(ONE, '/login');
  assert.ok(b.link(ONE));
  assert.equal(b.db.calls.length, 0);
});

test('sign-in on the page continues with the waiting file; password and token are not on disk', async (t) => {
  const b = await setup(t);
  await b.admit(ONE);
  await b.doc(ONE);
  const url = b.link(ONE);
  assert.match((await b.post(url, { email: 'one@uni', password: 'bad' })).html, /كلمة المرور غير صحيحة/);
  assert.match((await b.post(url, { email: 'one@uni', password: 'pw' })).html, /رمز التحقق/);
  assert.match((await b.post(url, { email_code: '1' })).html, /بريدك الجامعي/);
  assert.equal((await b.post(url, { code: '1111' })).status, 400);
  assert.match((await b.post(url, { code: '4321' })).html, /تم الربط/);
  await b.settle();
  assert.match(b.last(ONE).text, /أنشئ المحاضرة/);
  assert.equal((await b.post(url, { code: '4321' })).status, 410);
  const saved = readFileSync(b.file, 'utf8');
  assert.doesNotMatch(saved, /tok1-u21|one@uni/);
  assert.equal((await createStore(fileBackend(b.file), KEY)).loadSecret(ONE, 'session').token, 'tok1-u21');
  assert.equal((await createStore(fileBackend(b.file), 'cd'.repeat(32))).loadSecret(ONE, 'session'), null);
});

test('each lecturer writes only with their own account', async (t) => {
  const b = await setup(t);
  await b.admit(ONE);
  await b.admit(TWO);
  await b.signIn(ONE, 'one@uni');
  await b.signIn(TWO, 'two@uni');
  await b.doc(ONE);
  const oneButton = b.last(ONE).buttons.find((x) => x.text.includes('عملي')).callback_data;
  await b.tapData(TWO, oneButton);
  assert.match(b.last(TWO).text, /قديم/);
  assert.equal(b.db.lectures.length, 0);
  await b.tapData(ONE, oneButton);
  await b.doc(TWO);
  await b.tap(TWO, 'جديدة (عملي)');
  assert.deepEqual(b.db.writers, ['21', '22']);
});

test('/unlink signs out of the portal and deletes the user; so does removal by the admin', async (t) => {
  const b = await setup(t);
  await b.admit(ONE);
  await b.signIn(ONE, 'one@uni');
  await b.say(ONE, '/unlink');
  assert.deepEqual(b.db.loggedOut, []);
  await b.tap(ONE, 'احذف');
  assert.deepEqual(b.db.loggedOut, ['21']);
  assert.ok(!(ONE in JSON.parse(readFileSync(b.file, 'utf8'))));

  await b.admit(TWO);
  await b.say(TWO, '/login');
  const url = b.link(TWO);
  await b.say(ADMIN, '/users');
  await b.tap(ADMIN, 'User102');
  await b.tap(ADMIN, 'احذف');
  assert.equal((await fetch(url)).status, 410);
  assert.ok(!(TWO in JSON.parse(readFileSync(b.file, 'utf8'))));
});

test('page is hardened, and webhook updates need the secret and run once', async (t) => {
  const b = await setup(t);
  await b.say(ADMIN, '/login');
  const res = await fetch(b.link(ADMIN));
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.match(res.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal((await fetch(`${b.base}/login/${'x'.repeat(32)}`)).status, 410);
  assert.equal((await b.post(b.link(ADMIN), { email: 'x'.repeat(9000), password: 'p' })).status, 413);

  const send = (secret) => fetch(`${b.base}/telegram`, {
    method: 'POST', headers: { 'x-telegram-bot-api-secret-token': secret },
    body: JSON.stringify({ update_id: 5, message: { from: { id: ADMIN }, chat: { id: ADMIN, type: 'private' }, text: '/help' } }),
  });
  const before = b.sent.length;
  assert.equal((await send('wrong')).status, 403);
  assert.equal((await send(webhookSecret(KEY))).status, 200);
  assert.equal((await send(webhookSecret(KEY))).status, 200);
  await b.settle();
  assert.equal(b.sent.length, before + 1);
});

test('too many wrong passwords end the link', async (t) => {
  const b = await setup(t);
  await b.say(ADMIN, '/login');
  const url = b.link(ADMIN);
  for (let i = 0; i < 5; i++) await b.post(url, { email: 'one@uni', password: 'bad' });
  assert.equal((await b.post(url, { email: 'one@uni', password: 'pw' })).status, 410);
  assert.equal(b.db.calls.length, 5);
});

test('/status is for the admin and says whether the portal answers', async (t) => {
  const b = await setup(t);
  await b.say(ADMIN, '/status');
  assert.match(b.last(ADMIN).text, /السيرفر يوصله/);
  b.db.stop();
  await b.say(ADMIN, '/status');
  assert.match(b.last(ADMIN).text, /ما يوصله/);
});

test('a failed deletion is not reported as done', async () => {
  const sent = [];
  const telegram = { call: async () => {}, send: async (_id, text) => sent.push(text) };
  const backend = { load: async () => ({ 101: { name: 'x', approved: true } }), put: async () => {}, del: async () => { throw new Error('db down'); } };
  const { handleUpdate } = createHosted({ telegram, store: await createStore(backend, KEY), adminId: ADMIN, publicUrl: 'https://x' });
  await handleUpdate({ callback_query: { id: 'q', data: 'account:erase', from: { id: ONE }, message: { chat: { id: ONE, type: 'private' } } } });
  assert.equal(sent.length, 1);
  assert.match(sent[0], /صار خطأ/);
});

test('Postgres keeps the same data', { skip: !process.env.TEST_DATABASE_URL }, async () => {
  const { postgresBackend } = await import('../src/store.js');
  const open = async () => {
    const backend = postgresBackend(process.env.TEST_DATABASE_URL);
    return { backend, store: await createStore(backend, KEY) };
  };
  const a = await open();
  await a.store.set(7_000_000_001, { name: 'أ', approved: true });
  await a.store.saveSecret(7_000_000_001, 'session', { token: 't', userId: 3 });
  await a.store.set(2, { name: 'b', approved: false });
  await a.store.remove(2);
  for (const mark of ['x', 'y']) await a.backend.setNote('avatar', mark);
  await a.backend.close();
  const b = await open();
  assert.deepEqual(b.store.loadSecret(7_000_000_001, 'session'), { token: 't', userId: 3 });
  assert.equal(b.store.all().length, 1);
  assert.equal(await b.backend.getNote('avatar'), 'y');
  assert.equal(await b.backend.getNote('other'), null);
  await b.store.remove(7_000_000_001);
  await b.backend.close();
});

test('a saved password means only the emailed code is asked for, in the chat', async (t) => {
  const b = await setup(t);
  await b.admit(ONE);
  await b.signIn(ONE, 'one@uni', { save: '1' });
  assert.doesNotMatch(readFileSync(b.file, 'utf8'), /one@uni|password/);
  b.db.expire();
  const logins = () => b.db.calls.filter((c) => c.includes('users-login')).length;
  const before = logins();
  await b.settle();
  assert.equal(logins(), before); // nothing is requested until the lecturer comes back
  await b.doc(ONE);
  assert.match(b.last(ONE).text, /رمز التحقق/);
  assert.equal(b.link(ONE), undefined);
  await b.say(ONE, '1111');
  await b.tap(ONE, 'رمز جديد');
  await b.say(ONE, '4321');
  assert.match(b.last(ONE).text, /أنشئ المحاضرة/);

  await b.say(ONE, '/forget');
  assert.match(b.last(ONE).text, /انحذفت/);
  b.db.expire('tok3');
  await b.doc(ONE);
  assert.ok(b.link(ONE));
});

test('a changed password is forgotten after one try; signing in unticked also deletes it', async (t) => {
  const b = await setup(t);
  await b.admit(ONE);
  await b.signIn(ONE, 'one@uni', { save: '1' });
  b.db.password = 'new';
  b.db.expire();
  await b.doc(ONE);
  assert.ok(b.link(ONE));
  assert.equal(JSON.parse(readFileSync(b.file, 'utf8'))[ONE].credentials, undefined);

  b.db.password = 'pw';
  await b.signIn(ONE, 'one@uni', { save: '1' });
  assert.ok(JSON.parse(readFileSync(b.file, 'utf8'))[ONE].credentials);
  await b.signIn(ONE, 'one@uni');
  assert.equal(JSON.parse(readFileSync(b.file, 'utf8'))[ONE].credentials, undefined);
});

test('the template signs in, asks for the course, and comes back as an uploadable file', async (t) => {
  const b = await setup(t);
  await b.admit(ONE);
  assert.ok(b.last(ONE).buttons.some((x) => x.text === menu.TEMPLATE));
  assert.ok(!b.last(ONE).buttons.some((x) => x.text === menu.ADMIN));
  await b.say(ONE, menu.TEMPLATE);
  const url = b.link(ONE);
  await b.post(url, { email: 'one@uni', password: 'pw' });
  await b.post(url, { code: '4321' });
  await b.settle();
  await b.tap(ONE, 'أساسيات');
  assert.equal(b.last(ONE).name, 'حضور المحاضرة أساسيات البرمجة.xlsx');
  b.file2 = b.last(ONE).buffer;
  const who = { from: { id: ONE }, chat: { id: ONE, type: 'private' } };
  await b.update({ message: { ...who, document: { file_id: 'f', file_name: b.last(ONE).name, file_size: 9 } } });
  await b.tap(ONE, 'البارحة');
  assert.match(b.last(ONE).text, /أساسيات البرمجة[^]*غائب 4[^]*⚠️ كل الطلاب/);
});

test('my lectures lists only the counts, and writes nothing', async (t) => {
  const b = await setup(t);
  await b.admit(ONE);
  await b.signIn(ONE, 'one@uni');
  b.db.addLecture('2026-12-03', 1);
  await b.say(ONE, menu.LECTURES);
  await b.tap(ONE, 'أساسيات');
  assert.match(b.last(ONE).text, /2026-12-03 عملي/);
  assert.ok(!b.db.calls.some((c) => /^(PUT|DELETE)|POST lectures/.test(c)));
  await b.say(ONE, menu.ACCOUNT);
  assert.match(b.last(ONE).text, /حسابك مربوط/);
});

test('admin buttons do nothing for others', async (t) => {
  const b = await setup(t);
  await b.admit(ONE);
  await b.tapData(ONE, 'panel:users');
  assert.match(b.last(ONE).text, /ما تغير شي/);
  await b.say(ONE, menu.ADMIN);
  assert.doesNotMatch(b.last(ONE).text, /المستخدمين:/);
  await b.say(ADMIN, menu.ADMIN);
  assert.match(b.last(ADMIN).text, /المستخدمين: 1/);
});

test('the login page loads its pictures from the bot itself', async (t) => {
  const b = await setup(t);
  await b.admit(ONE);
  await b.say(ONE, '/login');
  const html = await (await fetch(b.link(ONE))).text();
  const paths = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(paths, ['/icon.png', '/signature.png']);
  for (const p of paths) {
    const res = await fetch(b.base + p);
    assert.equal(res.headers.get('content-type'), 'image/png');
    assert.equal(Buffer.from(await res.arrayBuffer()).toString('latin1', 1, 4), 'PNG');
  }
});

test('the bot sets its picture once, again for a new picture, and retries after a failure', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bot-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const backend = () => fileBackend(join(dir, 'users.json')); // a new one is a restart
  let [uploads, down] = [0, true];
  const telegram = {
    call: async () => ({ id: 5 }),
    setPhoto: async () => {
      if (down) throw new Error('down');
      uploads++;
    },
  };
  await assert.rejects(useAvatar(telegram, backend()));
  down = false;
  assert.equal(await useAvatar(telegram, backend()), true);
  assert.equal(await useAvatar(telegram, backend()), false);
  assert.equal(await useAvatar(telegram, backend(), Buffer.from('new')), true);
  assert.equal(uploads, 2);
});
