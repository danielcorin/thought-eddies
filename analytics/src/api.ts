import { TIME_ZONE } from './days';
import { Env } from './env';
import { readQuery } from './query';
import {
  countries,
  missingPages,
  pathsByDay,
  referrers,
  topPages,
} from './reports';
import { summary, trend } from './trend';

const DEFAULT_LIMIT = 100;

async function authorized(request: Request, env: Env): Promise<boolean> {
  if (!env.API_TOKEN) return false;
  const header = request.headers.get('Authorization') ?? '';
  // Compare hashes: equal lengths, and no hint about how much matched.
  const [given, expected] = await Promise.all(
    [header, `Bearer ${env.API_TOKEN}`].map((value) =>
      crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
    )
  );
  return crypto.subtle.timingSafeEqual(given!, expected!);
}

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export async function handleApi(request: Request, env: Env): Promise<Response> {
  if (!(await authorized(request, env)))
    return json({ error: 'Unauthorized' }, 401);
  if (request.method !== 'GET')
    return json({ error: 'Method not allowed' }, 405);

  const { pathname, searchParams } = new URL(request.url);
  const query = await readQuery(env.DB, searchParams);
  if (typeof query === 'string') return json({ error: query }, 400);
  const limit = Number(searchParams.get('limit') || DEFAULT_LIMIT);
  if (!Number.isInteger(limit) || limit < 1)
    return json({ error: 'limit must be a whole number above 0' }, 400);

  const { today: _, ...filters } = query;
  const about = { ...filters, timeZone: TIME_ZONE };
  // `total` tells a caller when `limit` cut the list short.
  const list = (name: string, rows: unknown[] | null) =>
    json({
      ...about,
      total: rows && rows.length,
      [name]: rows && rows.slice(0, limit),
    });

  switch (pathname) {
    case '/api/summary':
      return json({ ...about, ...(await summary(env.DB, query)) });
    case '/api/trend':
      return json({ ...about, ...(await trend(env.DB, query)) });
    case '/api/pages':
      return list('pages', await topPages(env.DB, query));
    case '/api/referrers':
      return list('referrers', await referrers(env.DB, query));
    case '/api/countries':
      return list('countries', await countries(env.DB, query));
    case '/api/missing':
      return list('missing', await missingPages(env.DB, query));
    case '/api/visits':
      return json({ ...about, paths: await pathsByDay(env.DB, query) });
    default:
      return json({ error: 'Not found' }, 404);
  }
}
