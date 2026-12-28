// Client for the university portal, using the same requests its own web page sends.
const API = 'https://uoaback.iconsjo.space/REST';
const SCREEN = '/professor/absence';
const STATE = { present: 1, absent: 2, excused: 3 };
const NAME_OF = Object.fromEntries(Object.entries(STATE).map(([k, v]) => [v, k]));
export const LECTURE_TYPE = { theory: 1, practical: 2 };

export class LoginNeeded extends Error {
  constructor() {
    super('انتهى تسجيل الدخول بالموقع');
    this.name = 'LoginNeeded';
  }
}

const messageOf = (b) => b?.Error?.message || b?.data?.message || b?.message;
const fileNo = (s) => String(s.student_filenumber ?? '').trim();

/**
 * `credentials()` gives { email, password } for signing in without a form.
 * `session` is { load(): token|null, save(token|null) }, so a restart doesn't need a new code.
 */
export function createSite({ credentials, session, api = API, fetchFn = fetch }) {
  let token = session.load();
  let screenId = null;

  /** `step` names the request without its query, which can hold a verification code. */
  const failed = (message, method, path, status = null) =>
    Object.assign(new Error(message), { step: `${method} ${path.split('?')[0]}`, status });

  async function request(method, path, { body, auth = true, screen = true } = {}) {
    if (auth && !token) throw new LoginNeeded();
    const headers = { accept: 'application/json' };
    // An empty body goes out as the portal's page sends it; as JSON ('""') the server rejects it.
    if (body === '') headers['content-type'] = 'application/x-www-form-urlencoded';
    else if (body !== undefined) headers['content-type'] = 'application/json';
    if (auth) headers['x-access-token'] = token;
    if (auth && screen) headers['screen-id'] = String(await screenIdFor());
    let res;
    try {
      res = await fetchFn(`${api}/${path}`, {
        method,
        headers,
        body: body === undefined || body === '' ? body : JSON.stringify(body),
        signal: AbortSignal.timeout(70_000),
      });
    } catch (e) {
      throw failed(e.name === 'TimeoutError' ? 'الموقع تأخر بالرد' : 'ما گدرت أوصل للموقع', method, path);
    }
    if (auth && res.status === 401) {
      forget();
      throw new LoginNeeded();
    }
    const json = await res.json().catch(() => null);
    if (!res.ok || !json || json.success === false || json.Error)
      throw failed(messageOf(json) || `الموقع رد بخطأ ${res.status}`, method, path, res.status);
    return { json, headers: res.headers };
  }

  const list = async (path, opts) => {
    const { json } = await request('GET', path, opts);
    if (!Array.isArray(json.data))
      throw Object.assign(failed('رد غير متوقع من الموقع', 'GET', path, 200), { fields: Object.keys(json.data ?? json) });
    return json.data;
  };

  function keep(value, userId) {
    if (!value) throw new Error('الموقع ما رجّع رمز دخول');
    token = value;
    session.save(value, userId);
  }
  function forget() {
    token = null;
    screenId = null;
    session.save(null);
  }

  // The portal groups pages by menu section: [{ group_id, screens: [{ screen_id, screen_route }] }].
  const screens = async () =>
    (await list('my-screens', { screen: false })).flatMap((g) => (Array.isArray(g.screens) ? g.screens : [g]));

  async function screenIdFor() {
    if (screenId === null) {
      const found = (await screens()).find((s) => String(s.screen_route ?? '').replace(/\/+$/, '') === SCREEN);
      if (found?.screen_id == null) throw failed('ما لگيت صفحة «الغياب» بقائمة صفحات حسابك', 'GET', 'my-screens', 200);
      screenId = found.screen_id;
    }
    return screenId;
  }

  async function confirm(userId, code) {
    const q = new URLSearchParams({ id: userId, code, expiry: '5' });
    const { headers } = await request('POST', `users-confirm?${q}`, { body: '', auth: false });
    keep(headers.get('x-access-token'), userId);
  }

  async function roster(lectureId) {
    return list(`lecture_pending_students?lecture_id=${lectureId}&all=1`);
  }
  const stateOf = (s) => (s.absence_id ? (NAME_OF[Number(s.absence_state_id)] ?? null) : null);

  return {
    loggedIn: () => Boolean(token),

    /** true when the portal answers from this machine, else what went wrong. */
    async ping() {
      try {
        const res = await fetchFn(`${api}/app-status`, { signal: AbortSignal.timeout(20_000) });
        return res.ok || `HTTP ${res.status}`;
      } catch (e) {
        return e.cause?.code ?? e.name;
      }
    },

    /** → { userId, via } when the site wants a verification code, or null when already signed in. */
    async login(via = 'app', account = credentials()) {
      forget();
      const { json } = await request('POST', 'users-login', {
        auth: false,
        body: { ...account, code_via: via, ...(via === 'app' && { no_code_ready: true }) },
      });
      const user = json.data;
      if (user?.must_change_password) throw new Error('الموقع يريدك تغير كلمة المرور أول');
      if (!user?.id) throw new Error('رد غير متوقع من الموقع عند تسجيل الدخول');
      // Accounts without a second step: the site hands its own page the code to send back.
      if (user.code_via === 'none' && user.auto_code) {
        await confirm(user.id, user.auto_code);
        return null;
      }
      return { userId: user.id, via: user.code_via === 'app' ? 'app' : 'email' };
    },
    confirm,

    /** Ends the session on the portal too, when it answers; always forgets it here. */
    async logout(userId) {
      try {
        if (token && userId) await request('DELETE', `users-logout?id=${userId}`, { screen: false });
      } catch {
        // The portal's own page ignores this failure as well.
      }
      forget();
    },

    async courses() {
      return (await list('curriculums?prefer=latest')).map((c) => ({
        id: c.id,
        name: String(c.course_name_ar ?? c.course_namear ?? '').trim(),
        detail: [c.study_type, c.semester_type].filter(Boolean).join(' · '),
      }));
    },

    /** Lectures of the course that this account may edit. */
    async lectures(courseId) {
      return (await list(`lectures?curriculum_id=${courseId}`))
        .filter((l) => l.is_mine && !l.is_readonly)
        .map((l) => ({
          id: l.id,
          date: String(l.lecture_date).slice(0, 10),
          type: Number(l.lecture_typeid ?? l.lecture_type_id) === LECTURE_TYPE.practical ? 'practical' : 'theory',
          present: l.attended_count ?? 0,
          absent: l.absent_count ?? 0,
          excused: l.excused_count ?? 0,
        }));
    },

    /** Students a new lecture of the course would have, by name. */
    async students(courseId) {
      return (await list(`curriculum_lecture_students?curriculum_id=${courseId}`))
        .map((s) => ({
          fileNo: String(s.student_filenumber ?? s.student_file_number ?? '').trim(),
          name: String(s.student_namear ?? s.name_ar ?? '').trim(),
        }))
        .filter((s) => s.fileNo)
        .sort((a, b) => a.name.localeCompare(b.name, 'ar'));
    },

    screenRoutes: async () => (await screens()).map((s) => `${s.screen_id} ${s.screen_route}`),

    /** Read-only look at what the portal really returns: field names and counts, no student data. */
    async inspect(courseId) {
      const lectures = await list(`lectures?curriculum_id=${courseId}`);
      const out = { lectures: lectures.length, lectureFields: Object.keys(lectures[0] ?? {}), samples: [] };
      for (const l of lectures.slice(0, 3)) {
        const students = await roster(l.id);
        const states = {};
        for (const s of students) states[stateOf(s) ?? 'other'] = (states[stateOf(s) ?? 'other'] ?? 0) + 1;
        out.samples.push({
          date: l.lecture_date, typeid: l.lecture_typeid ?? l.lecture_type_id, is_mine: l.is_mine, is_readonly: l.is_readonly,
          session_status: l.session_status, attended: l.attended_count, absent: l.absent_count,
          students: students.length, withFileNo: students.filter(fileNo).length, states,
          studentFields: Object.keys(students[0] ?? {}),
        });
      }
      return out;
    },

    /** One lecture's students: [{ studentId, fileNo, name, status }], status null when unrecorded. */
    async record(lectureId) {
      return (await roster(lectureId)).map((s) => ({
        studentId: s.student_id, fileNo: fileNo(s), name: String(s.student_namear ?? '').trim(), status: stateOf(s),
      }));
    },

    /** Changes one student and returns the status the portal then shows. */
    async setStatus(lectureId, studentId, status) {
      await request('PUT', 'lecture_absence_record', {
        body: { lecture_id: lectureId, student_id: studentId, absence_stateid: STATE[status] },
      });
      return stateOf((await roster(lectureId)).find((s) => s.student_id === studentId) ?? {});
    },

    /**
     * Writes attendance to `lectureId`, or to a new lecture when it is null, then reads it back.
     * Students of the lecture that the file doesn't mention are left as they are.
     */
    async submit({ lectureId = null, courseId, date, type, students }) {
      let sessionOpen = false;
      if (lectureId === null) {
        const { json } = await request('POST', 'lectures', {
          body: {
            curriculum_id: courseId,
            lecture_date: date,
            lecture_typeid: LECTURE_TYPE[type],
            registration_duration_minutes: 1,
          },
        });
        const created = Array.isArray(json.data) ? json.data[0] : json.data;
        lectureId = created?.id;
        if (!lectureId) throw new Error('الموقع ما رجّع رقم المحاضرة الجديدة');
        // A new lecture opens QR sign-in; close it so nobody can scan over the file.
        try {
          await request('PUT', `lecture_session?lecture_id=${lectureId}`, {
            body: { lecture_id: lectureId, action: 'close' },
          });
        } catch {
          sessionOpen = true;
        }
      }

      const byFileNo = new Map((await roster(lectureId)).map((s) => [fileNo(s), s]));
      const unmatched = students.filter((s) => !byFileNo.has(s.fileNo));
      const known = students.filter((s) => byFileNo.has(s.fileNo));
      for (const status of Object.keys(STATE)) {
        const ids = known
          .filter((s) => s.status === status && stateOf(byFileNo.get(s.fileNo)) !== status)
          .map((s) => byFileNo.get(s.fileNo).student_id);
        if (!ids.length) continue;
        await request('PUT', 'lecture_absence_record', {
          body: { lecture_id: lectureId, student_ids: ids, absence_stateid: STATE[status] },
        });
      }

      const after = await roster(lectureId);
      const now = new Map(after.map((s) => [fileNo(s), stateOf(s)]));
      const count = (k) => after.filter((s) => stateOf(s) === k).length;
      const inFile = new Set(students.map((s) => s.fileNo));
      return {
        present: count('present'),
        absent: count('absent'),
        excused: count('excused'),
        unmatched,
        wrong: known.filter((s) => now.get(s.fileNo) !== s.status),
        notInFile: after.filter((s) => !inFile.has(fileNo(s))).length,
        sessionOpen,
      };
    },
  };
}
