import { chartScript, shortDate, weeksChart } from './chart';
import { addDays, dayOf } from './days';
import { DEFAULT_SITE, Env } from './env';
import { html, Html } from './html';
import { coverage, missingPages, Range, referrers, topPages } from './reports';
import { STYLE } from './style';
import { typicalDays } from './weeks';

const ORIGIN = `https://www.${DEFAULT_SITE}`;
const DAYS = 30;
const WEEKS = 52;
const ROWS = 15;

/**
 * Whether Cloudflare Access signed this request in. Cloudflare sets
 * `ctx.access` after checking the token, so it is missing when no Access
 * application covers the page, and a request can't fake it. The audience check
 * ties it to this page's own application.
 */
const signedIn = (env: Env, ctx: ExecutionContext): boolean =>
  env.ACCESS_AUD !== '' && ctx.access?.aud === env.ACCESS_AUD;

const pageTitle = ({ title, path }: { title: string; path: string }) =>
  title.replace(/ \| Thought Eddies$/, '') || path;

interface Row {
  label: Html;
  visits: number;
  flagged: number;
}

const countTable = (name: string, rows: Row[], empty: string): Html =>
  rows.length === 0
    ? html`<p class="quiet">${empty}</p>`
    : html`<table>
        <thead>
          <tr>
            <th>${name}</th>
            <th>Visits</th>
            <th>Flagged</th>
          </tr>
        </thead>
        <tbody>
          ${rows.map(
            (row) =>
              html`<tr>
                <td>${row.label}</td>
                <td>${row.visits}</td>
                <td class="quiet">${row.flagged || ''}</td>
              </tr>`
          )}
        </tbody>
      </table>`;

export async function handlePage(
  request: Request,
  env: Env,
  ctx: ExecutionContext
): Promise<Response> {
  if (!signedIn(env, ctx))
    return new Response('Sign in through Cloudflare Access to see this page.', {
      status: 403,
    });
  if (request.method !== 'GET') return new Response(null, { status: 405 });

  const today = dayOf(new Date());
  const range: Range = {
    site: DEFAULT_SITE,
    source: 'visits',
    from: addDays(today, 1 - DAYS),
    to: today,
  };
  const [covered, weeks, pages, sources, missing] = await Promise.all([
    coverage(env.DB, range.site, 'visits'),
    typicalDays(env.DB, range.site, today, WEEKS),
    topPages(env.DB, range, ROWS),
    referrers(env.DB, range),
    missingPages(env.DB, range),
  ]);
  const since = covered && dayOf(covered.first);
  const total = (key: 'visits' | 'flagged') =>
    sources.reduce((sum, source) => sum + source[key], 0);

  const body = html`<main>
    <h1>${DEFAULT_SITE}</h1>

    <h2>Visits on a typical day, by week</h2>
    ${weeksChart(weeks)}

    <h2>Last ${DAYS} days</h2>
    <p>
      ${
        since === null
          ? 'No visits counted yet.'
          : html`${total('visits').toLocaleString('en-US')}
            visits${
              total('flagged') > 0 &&
              html`, and ${total('flagged').toLocaleString('en-US')} more
              flagged as automated`
            }.${
              since > range.from && html` Counting began ${shortDate(since)}.`
            }`
      }
    </p>

    <h3>Pages</h3>
    ${countTable(
      'Page',
      pages.map((page) => ({
        ...page,
        label: html`<a href="${ORIGIN + page.path}">${pageTitle(page)}</a>`,
      })),
      'None yet.'
    )}

    <h3>Referrers</h3>
    ${countTable(
      'Site',
      sources
        .filter(({ ref }) => ref !== DEFAULT_SITE)
        .slice(0, ROWS)
        .map((source) => ({
          ...source,
          label: source.ref ? html`${source.ref}` : html`<i>None sent</i>`,
        })),
      'None yet.'
    )}

    <h3>Missing pages, latest first</h3>
    ${countTable(
      'Address',
      missing
        .sort((a, b) => b.last.localeCompare(a.last))
        .slice(0, ROWS)
        .map((page) => {
          const from = page.referrers.filter(({ ref }) => ref);
          return {
            ...page,
            label: html`${page.path}
              <small
                >${shortDate(dayOf(page.last))}${
                  from.length > 0 &&
                  ` from ${from
                    .slice(0, 3)
                    .map(({ ref }) => ref)
                    .join(', ')}`
                }</small
              >`,
          };
        }),
      'None in this time.'
    )}
  </main>`;

  const nonce = crypto.randomUUID();
  return new Response(
    `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${DEFAULT_SITE} visits</title>
<style>${STYLE}</style>
</head>
<body>
${body.text}
<script nonce="${nonce}">${chartScript(weeks)}</script>
</body>
</html>`,
    {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Robots-Tag': 'noindex',
      },
    }
  );
}
