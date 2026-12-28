import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import pg from 'pg';

// A backend's notes are small facts about the bot itself, not about a user.

/** Keeps users in one JSON file, for a host with its own disk. */
export function fileBackend(file) {
  let users = {};
  async function write() {
    await writeFile(`${file}.tmp`, JSON.stringify(users), { mode: 0o600 });
    await rename(`${file}.tmp`, file);
  }
  return {
    async load() {
      try {
        users = JSON.parse(await readFile(file, 'utf8'));
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
        await mkdir(dirname(file), { recursive: true, mode: 0o700 });
      }
      return structuredClone(users);
    },
    put: (id, user) => ((users[id] = user), write()),
    del: (id) => (delete users[id], write()),
    getNote: (name) => readFile(`${file}.${name}`, 'utf8').catch(() => null),
    setNote: (name, value) => writeFile(`${file}.${name}`, value, { mode: 0o600 }),
  };
}

/** Keeps users in Postgres, for a host whose disk is wiped on every restart. */
export function postgresBackend(connectionString) {
  const pool = new pg.Pool({ connectionString, max: 2, connectionTimeoutMillis: 20_000 });
  // The database closes idle connections when it goes to sleep; the next query opens a new one.
  pool.on('error', () => {});
  return {
    async load() {
      await pool.query('CREATE TABLE IF NOT EXISTS bot_users (id bigint PRIMARY KEY, data jsonb NOT NULL)');
      await pool.query('CREATE TABLE IF NOT EXISTS bot_notes (name text PRIMARY KEY, value text NOT NULL)');
      const { rows } = await pool.query('SELECT id, data FROM bot_users');
      return Object.fromEntries(rows.map((r) => [r.id, r.data]));
    },
    put: (id, user) =>
      pool.query('INSERT INTO bot_users VALUES ($1, $2) ON CONFLICT (id) DO UPDATE SET data = $2', [id, user]),
    del: (id) => pool.query('DELETE FROM bot_users WHERE id = $1', [id]),
    async getNote(name) {
      const { rows } = await pool.query('SELECT value FROM bot_notes WHERE name = $1', [name]);
      return rows[0]?.value ?? null;
    },
    setNote: (name, value) =>
      pool.query('INSERT INTO bot_notes VALUES ($1, $2) ON CONFLICT (name) DO UPDATE SET value = $2', [name, value]),
    close: () => pool.end(),
  };
}

/**
 * Users of the hosted bot: Telegram id → { name, approved, session?, credentials? }. Read from memory, written
 * through to `backend`; the changing calls resolve once saved. Portal sessions, and the password of
 * a user who chose to save it, are encrypted (AES-256-GCM, bound to their user and purpose). The key
 * comes from SECRET_KEY and is never in the backend.
 */
export async function createStore(backend, secret) {
  if (secret.length < 32) throw new Error('SECRET_KEY قصير، لازم 32 حرف أو أكثر');
  const key = createHash('sha256').update(secret).digest();
  const users = await backend.load();
  let writes = Promise.resolve();
  const inOrder = (work) => {
    const done = writes.then(work);
    writes = done.catch(() => {});
    return done;
  };
  const save = (id) => {
    const user = structuredClone(users[id]);
    return inOrder(() => backend.put(id, user));
  };

  function seal(id, field, value) {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(`${id}:${field}`));
    const data = Buffer.concat([c.update(JSON.stringify(value), 'utf8'), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), data]).toString('base64');
  }
  function open(id, field, sealed) {
    const b = Buffer.from(sealed, 'base64');
    const d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12)).setAAD(Buffer.from(`${id}:${field}`));
    d.setAuthTag(b.subarray(12, 28));
    return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'));
  }

  return {
    get: (id) => users[id],
    all: () => Object.entries(users).map(([id, u]) => ({ id: Number(id), ...u })),
    set(id, fields) {
      users[id] = { ...users[id], ...fields };
      return save(id);
    },
    remove(id) {
      delete users[id];
      return inOrder(() => backend.del(id));
    },
    /** `field` is 'session' or 'credentials'. → the value or null, also when the key has changed since. */
    loadSecret(id, field) {
      try {
        return users[id]?.[field] ? open(id, field, users[id][field]) : null;
      } catch {
        return null;
      }
    },
    async saveSecret(id, field, value) {
      if (!users[id]) return; // removed meanwhile: nothing about them may come back
      if (value) users[id][field] = seal(id, field, value);
      else if (users[id][field]) delete users[id][field];
      else return;
      await save(id);
    },
  };
}
