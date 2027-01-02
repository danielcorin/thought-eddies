import { botReason } from './bots';
import { Env, SITES } from './env';
import { utcDay, visitHash } from './seen';

const MAX_BODY = 8 * 1024;
const MAX_PATH = 1024;
const MAX_TITLE = 300;

interface Visit {
  path: string;
  title: string;
  missing: boolean;
  webdriver: boolean;
  referrer: string;
}

const refuse = (status: number) => new Response(null, { status });

/** The body as text, or null once it passes the limit. */
async function readBody(request: Request): Promise<string | null> {
  if (!request.body) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request.body as ReadableStream<Uint8Array>) {
    size += chunk.byteLength;
    if (size > MAX_BODY) return null;
    chunks.push(chunk);
  }
  return new Blob(chunks).text();
}

const withoutQuery = (path: string) => path.split(/[?#]/, 1)[0] ?? '';

function parseVisit(body: string): Visit | null {
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    return null;
  }
  if (typeof data !== 'object' || data === null) return null;
  const { path, title, referrer, missing, webdriver } = data as Record<
    string,
    unknown
  >;
  if (typeof path !== 'string' || !path.startsWith('/')) return null;
  const clean = withoutQuery(path);
  if (clean.length > MAX_PATH) return null;
  return {
    path: clean,
    title: typeof title === 'string' ? title.trim().slice(0, MAX_TITLE) : '',
    missing: missing === true,
    webdriver: webdriver === true,
    referrer: typeof referrer === 'string' ? referrer : '',
  };
}

/** The referring site, plus the page when it is one of our own. */
function parseReferrer(
  referrer: string,
  site: string
): { host: string | null; path: string | null } {
  // android-app://com.example/ is a referrer too, so any scheme counts.
  const url = URL.parse(referrer);
  if (!url?.host) return { host: null, path: null };
  const host = url.host
    .toLowerCase()
    .replace(/^www\./, '')
    .slice(0, 255);
  return {
    host,
    path: host === site ? url.pathname.slice(0, MAX_PATH) : null,
  };
}

export async function handleCollect(
  request: Request,
  env: Env
): Promise<Response> {
  if (request.method !== 'POST') return refuse(405);
  const site = SITES[request.headers.get('Origin') ?? ''];
  if (!site) return refuse(403);

  const ip = request.headers.get('CF-Connecting-IP') ?? '';
  // Cloudflare holds this key in memory for a minute. Nothing here stores it.
  const { success } = await env.LIMITER.limit({ key: ip });
  if (!success) return refuse(429);

  const body = await readBody(request);
  if (body === null) return refuse(413);
  const visit = parseVisit(body);
  if (!visit) return refuse(400);

  const now = new Date();
  const day = utcDay(now);
  const userAgent = request.headers.get('User-Agent') ?? '';
  const { country, asn } = (request.cf ??
    {}) as Partial<IncomingRequestCfProperties>;
  const bot = botReason({ webdriver: visit.webdriver, userAgent, asn });
  const referrer = parseReferrer(visit.referrer, site);
  const hash = await visitHash(env, day, {
    site,
    ip,
    userAgent,
    path: visit.path,
  });

  // A batch is one transaction, so a visit is never marked seen without being
  // counted. changes() is 0 when the hash was already there.
  await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO seen (hash, day) VALUES (?, ?)').bind(
      hash,
      day
    ),
    env.DB.prepare(
      `INSERT INTO visits
         (site, at, path, title, missing, ref_host, ref_path, country, bot, asn)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE changes() = 1`
    ).bind(
      site,
      now.toISOString().slice(0, 19) + 'Z',
      visit.path,
      visit.title,
      visit.missing ? 1 : 0,
      referrer.host,
      referrer.path,
      country ?? null,
      bot,
      bot ? (asn ?? null) : null
    ),
  ]);
  return new Response(null, { status: 204 });
}
