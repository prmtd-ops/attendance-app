import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const asset = (name) => readFileSync(new URL(`../assets/${name}`, import.meta.url));

/** Pictures the web pages may load: path → PNG. */
export const IMAGES = { '/icon.png': asset('icon.png'), '/signature.png': asset('signature.png') };

/**
 * Gives the bot its Telegram picture, once per picture and bot: a free host restarts many times a
 * day, and every upload adds one more photo to the bot's profile.
 */
export async function useAvatar(telegram, backend, photo = asset('avatar.jpg')) {
  const { id } = await telegram.call('getMe');
  const mark = `${id}:${createHash('sha256').update(photo).digest('hex')}`;
  if ((await backend.getNote('avatar')) === mark) return false;
  await telegram.setPhoto(photo);
  await backend.setNote('avatar', mark);
  return true;
}
