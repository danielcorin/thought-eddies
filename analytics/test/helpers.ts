import { applyD1Migrations, reset } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';

export const IP = '203.0.113.77';
export const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15';

export async function freshDatabase() {
  await reset();
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
}

interface Send {
  body?: BodyInit;
  method?: string;
  headers?: Record<string, string>;
  cf?: { country?: string; asn?: number };
}

/** Posts a visit the way the blog's script does. */
export function send(visit: Record<string, unknown>, options: Send = {}) {
  return exports.default.fetch('https://www.danielcorin.com/_/page', {
    method: options.method ?? 'POST',
    headers: {
      Origin: 'https://www.danielcorin.com',
      'CF-Connecting-IP': IP,
      'User-Agent': USER_AGENT,
      ...options.headers,
    },
    body:
      options.body ??
      (options.method === 'GET' ? undefined : JSON.stringify(visit)),
    cf: options.cf ?? { country: 'US', asn: 7922 },
  } as RequestInit);
}

export const visits = async () =>
  (await env.DB.prepare('SELECT * FROM visits ORDER BY id').all()).results;

export const insertVisit = (visit: Record<string, string | number | null>) => {
  const row = { site: 'danielcorin.com', title: '', ...visit };
  return env.DB.prepare(
    `INSERT INTO visits (${Object.keys(row).join()}) VALUES (${Object.keys(row)
      .map(() => '?')
      .join()})`
  )
    .bind(...Object.values(row))
    .run();
};

export const insertHistory = (
  hour: string,
  path: string,
  ref: string,
  count: number,
  missing = 0
) =>
  env.DB.prepare(
    `INSERT INTO goatcounter_hits (site, hour, path, ref, title, missing, count)
     VALUES ('danielcorin.com', ?, ?, ?, 'Old title', ?, ?)`
  )
    .bind(hour, path, ref, missing, count)
    .run();
