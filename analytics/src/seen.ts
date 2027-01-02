import { Env } from './env';

const HOUR = 3600;

export const utcDay = (now: Date): string => now.toISOString().slice(0, 10);

/**
 * The day's random salt. It lives in KV, which deletes it an hour after the
 * day ends. D1 would keep it: Time Travel can restore deleted rows for weeks.
 */
async function saltFor(env: Env, day: string): Promise<string> {
  const key = `salt:${day}`;
  const existing = await env.SALTS.get(key);
  if (existing) return existing;
  const salt = crypto.randomUUID() + crypto.randomUUID();
  const dayEnds = Date.parse(`${day}T00:00:00Z`) / 1000 + 24 * HOUR;
  await env.SALTS.put(key, salt, { expiration: dayEnds + HOUR });
  return salt;
}

/**
 * Identifies one person on one page for one day. The path is part of the
 * hash, so two rows can't be tied to the same person.
 */
export async function visitHash(
  env: Env,
  day: string,
  visit: { site: string; ip: string; userAgent: string; path: string }
): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(await saltFor(env, day)),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const message = JSON.stringify([
    visit.site,
    visit.ip,
    visit.userAgent,
    visit.path,
  ]);
  const signature = await crypto.subtle.sign(
    'HMAC',
    key,
    encoder.encode(message)
  );
  return Array.from(new Uint8Array(signature), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('');
}

/**
 * Runs just before midnight UTC. Making tomorrow's salt early gives KV time to
 * copy it everywhere, so locations agree on it when the day starts.
 */
export async function prepareNextDay(env: Env, now: Date): Promise<void> {
  await env.DB.prepare('DELETE FROM seen WHERE day < ?')
    .bind(utcDay(now))
    .run();
  await saltFor(env, utcDay(new Date(now.getTime() + 24 * HOUR * 1000)));
}
