import http from 'node:http';

/** In-memory stand-in for the portal, shaped after the requests its web page makes. */
export async function startFakeSite({ twoStep = true } = {}) {
  const accounts = { 'a@b': 9, 'one@uni': 21, 'two@uni': 22 };
  const db = { lectures: [], records: new Map(), closed: [], loggedOut: [], writers: [], calls: [], ignoreWrites: false };
  const students = [1, 2, 3, 4].map((i) => ({ student_id: 500 + i, student_filenumber: String(1000 + i), student_namear: `طالب ${i}` }));
  let nextId = 10;
  let token = 'tok1';
  db.expire = (next = 'tok2') => (token = next);
  db.addLecture = (date, state) => {
    const l = { id: nextId++, lecture_date: `${date}T00:00:00`, lecture_typeid: 2, is_mine: true, is_readonly: false };
    db.lectures.push(l);
    db.records.set(l.id, new Map(students.map((s) => [s.student_id, state])));
    return l;
  };

  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const isJson = req.headers['content-type'] === 'application/json';
    const body = raw && isJson ? JSON.parse(raw) : undefined;
    const url = new URL(req.url, 'http://x');
    const path = url.pathname.slice(1);
    const q = url.searchParams;
    db.calls.push(`${req.method} ${path}`);
    const send = (status, json, headers = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(json));
    };
    const ok = (data, headers) => send(200, { success: true, data }, headers);
    const fail = (status, message) => send(status, { success: false, Error: { message } });

    // Like Express, only objects and arrays are accepted as JSON bodies.
    if (body !== undefined && typeof body !== 'object') return fail(500, 'حدث خطأ غير متوقع');
    if (path === 'app-status') return ok({});
    if (path === 'users-login') {
      const id = accounts[body.email];
      if (body.password !== (db.password ?? 'pw') || !id) return fail(400, 'كلمة المرور غير صحيحة');
      return ok(twoStep ? { id, role_id: 3, code_via: body.code_via } : { id, role_id: 3, code_via: 'none', auto_code: '4321' });
    }
    if (path === 'users-confirm') {
      if (q.get('code') !== '4321') return fail(400, 'رمز التحقق غير صحيح');
      return ok({}, { 'x-access-token': `${token}` + (q.get('id') === '9' ? '' : `-u${q.get('id')}`) });
    }
    const [given, user] = String(req.headers['x-access-token']).split('-u');
    if (given !== token || db.loggedOut.includes(user)) return fail(401, 'unauthorized');
    if (path === 'users-logout') return db.loggedOut.push(q.get('id')), ok({});
    if (path === 'my-screens') return ok([
      { group_id: 1, group_name_ar: 'عام', screens: [{ screen_id: 5, screen_route: '/dashboard' }] },
      { group_id: 2, group_name_ar: 'التدريسي', screens: [{ screen_id: 77, screen_route: '/professor/absence' }] },
    ]);
    if (req.headers['screen-id'] !== '77') return fail(403, 'screen');

    const id = Number(q.get('lecture_id') ?? body?.lecture_id);
    if (path === 'curriculums') return ok([{ id: 1, course_name_ar: 'أساسيات البرمجة' }, { id: 2, course_name_ar: 'مادة ثانية' }]);
    if (path === 'curriculum_lecture_students') return ok(students);
    if (path === 'lectures' && req.method === 'GET') return ok(db.lectures);
    if (path === 'lectures' && req.method === 'POST') {
      const l = db.addLecture(body.lecture_date, 2);
      db.writers.push(user);
      l.lecture_typeid = body.lecture_typeid;
      return ok([{ id: l.id }]);
    }
    if (path === 'lecture_session') return db.closed.push(id), ok({});
    if (path === 'lecture_pending_students')
      return ok(students.map((s) => ({ ...s, absence_id: 1, absence_state_id: db.records.get(id).get(s.student_id) })));
    if (path === 'lecture_absence_record' && req.method === 'PUT') {
      if (!db.ignoreWrites) for (const s of body.student_ids ?? [body.student_id]) db.records.get(id).set(s, body.absence_stateid);
      return ok({});
    }
    return fail(404, path);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  db.api = `http://127.0.0.1:${server.address().port}`;
  db.stop = () => (server.close(), server.closeAllConnections());
  return db;
}
