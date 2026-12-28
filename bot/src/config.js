import { readFileSync, rmSync, writeFileSync } from 'node:fs';

export const need = (name) => {
  const v = process.env[name]?.trim();
  if (!v) {
    console.error(`ناقص ${name} بملف .env`);
    process.exit(1);
  }
  return v;
};

const SESSION = new URL('../.session', import.meta.url);
export const session = {
  load: () => {
    try {
      return readFileSync(SESSION, 'utf8').trim() || null;
    } catch {
      return null;
    }
  },
  save: (token) => (token ? writeFileSync(SESSION, token, { mode: 0o600 }) : rmSync(SESSION, { force: true })),
};
