import { isDay, TIME_ZONE } from './days';
import { DEFAULT_SITE, Env } from './env';
import {
  missingPages,
  pathsByDay,
  Range,
  referrerPages,
  referrers,
} from './reports';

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
  const from = searchParams.get('from');
  const to = searchParams.get('to');
  const source = searchParams.get('source') ?? 'visits';
  if (!isDay(from) || !isDay(to) || from > to)
    return json({ error: 'from and to must be days, such as 2027-01-02' }, 400);
  if (source !== 'visits' && source !== 'goatcounter')
    return json({ error: 'source must be visits or goatcounter' }, 400);
  const site = searchParams.get('site') ?? DEFAULT_SITE;
  const range: Range = { site, source, from, to };
  const about = { ...range, timeZone: TIME_ZONE };

  switch (pathname) {
    case '/api/visits':
      return json({ ...about, paths: await pathsByDay(env.DB, range) });
    case '/api/referrers': {
      const ref = searchParams.get('ref');
      return ref === null
        ? json({ ...about, referrers: await referrers(env.DB, range) })
        : json({
            ...about,
            ref,
            pages: await referrerPages(env.DB, range, ref),
          });
    }
    case '/api/missing':
      return json({ ...about, pages: await missingPages(env.DB, range) });
    default:
      return json({ error: 'Not found' }, 404);
  }
}
