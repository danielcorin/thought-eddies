import { chartScript, shortDate, trendChart } from './chart';
import { dayOf } from './days';
import { Env } from './env';
import { html, Html } from './html';
import { Query, rangeLength, readQuery } from './query';
import {
  countries,
  missingPages,
  referrers,
  Source,
  topPages,
} from './reports';
import { STYLE } from './style';
import { Summary, summary, trend } from './trend';

const ROWS = 15;
const PRESETS = [
  ['7', '7 days'],
  ['30', '30 days'],
  ['90', '90 days'],
  ['365', '1 year'],
  ['all', 'All'],
] as const;
const SOURCES: [Source, string][] = [
  ['visits', 'This counter'],
  ['goatcounter', 'GoatCounter'],
];

/**
 * Whether Cloudflare Access signed this request in. Cloudflare sets
 * `ctx.access` after checking the token, so it is missing when no Access
 * application covers the page, and a request can't fake it. The audience check
 * ties it to this page's own application.
 */
const signedIn = (env: Env, ctx: ExecutionContext): boolean =>
  env.ACCESS_AUD !== '' && ctx.access?.aud === env.ACCESS_AUD;

// The blog's name has been on either side of the title, and was Way Enough.
const pageTitle = ({ title, path }: { title: string; path: string }) =>
  title.replace(/ \| Thought Eddies$|^(Thought Eddies \||Way Enough -) /, '') ||
  path;

const number = (value: number) => value.toLocaleString('en-US');

const isOwn = (ref: string, site: string) =>
  ref.replace(/^www\./, '').split('/')[0] === site;

const regions = new Intl.DisplayNames('en', { type: 'region' });
function countryName(code: string): string {
  try {
    return (code && regions.of(code)) || 'Unknown';
  } catch {
    return code;
  }
}

/** This page's address with some filters changed. Null removes one. */
type Link = (changes: Record<string, string | null>) => string;

const linker =
  (params: URLSearchParams): Link =>
  (changes) => {
    const next = new URLSearchParams(params);
    for (const [name, value] of Object.entries(changes))
      if (value === null) next.delete(name);
      else next.set(name, value);
    return `/?${next}`;
  };

function filters(query: Query, params: URLSearchParams, link: Link): Html {
  const custom = params.has('from');
  const days = custom ? null : params.get('days') || '30';
  const choice = (href: string, text: string, current: boolean) =>
    html`<a href="${href}" ${current && html`aria-current="true"`}>${text}</a>`;
  const kept = ['source', 'path', 'ref'].filter((name) => params.has(name));

  return html`<nav aria-label="Filters">
    <div class="choices">
      ${PRESETS.map(([value, text]) =>
        choice(
          link({ days: value, from: null, to: null }),
          text,
          days === value
        )
      )}
    </div>
    <form>
      ${kept.map(
        (name) =>
          html`<input
            type="hidden"
            name="${name}"
            value="${params.get(name)}"
          />`
      )}
      <input
        type="date"
        name="from"
        aria-label="From"
        value="${query.from}"
        max="${query.today}"
        required
      />
      <span>to</span>
      <input
        type="date"
        name="to"
        aria-label="To"
        value="${query.to}"
        max="${query.today}"
        required
      />
      <button>Show</button>
    </form>
    <div class="choices">
      ${SOURCES.map(([value, text]) =>
        choice(link({ source: value }), text, query.source === value)
      )}
    </div>
  </nav>`;
}

/** What the lists are narrowed to, with a way back out. */
function narrowed(
  query: Query,
  link: Link,
  title: string | null
): Html | false {
  if (query.path === null && query.ref === null) return false;
  return html`<p class="narrowed">
    ${
      query.path !== null &&
      html`<span
        ><a href="https://www.${query.site + query.path}"
          >${title ?? query.path}</a
        >
        <a href="${link({ path: null })}">All pages</a></span
      >`
    }
    ${
      query.ref !== null &&
      html`<span
        >From ${query.ref || 'no referrer'}
        <a href="${link({ ref: null })}">All referrers</a></span
      >`
    }
  </p>`;
}

function totals(query: Query, { visits, flagged, previous }: Summary): Html {
  const covered = query.covered[query.source];
  const length = rangeLength(query);
  const change = previous && Math.round(((visits - previous) / previous) * 100);
  const notes: string[] = [];
  if (!covered) notes.push('Nothing counted yet.');
  else {
    if (covered.first > query.from)
      notes.push(`Counting began ${shortDate(covered.first, true)}.`);
    if (covered.last < query.to)
      notes.push(
        `GoatCounter’s numbers were last imported ${shortDate(covered.last, true)}.`
      );
  }
  return html`<p class="total"><b>${number(visits)}</b> visits</p>
    <p class="quiet">
      ${
        change !== null &&
        html`${
          change === 0
            ? 'About the same as'
            : `${number(Math.abs(change))}% ${change > 0 ? 'more' : 'fewer'} than`
        }
        the ${length === 1 ? 'day' : `${length} days`} before. `
      }
      ${flagged > 0 && html`${number(flagged)} more flagged as automated. `}
      ${notes.join(' ')}
    </p>`;
}

interface Row {
  label: Html;
  visits: number;
  flagged: number;
}

function countTable(
  heading: string,
  column: string,
  all: Row[],
  flags: boolean,
  bars = true
): Html {
  const rows = all.slice(0, ROWS);
  const most = Math.max(1, ...rows.map((row) => row.visits));
  return html`<section>
    <h2>${heading}</h2>
    ${
      rows.length === 0
        ? html`<p class="quiet">None in this range.</p>`
        : html`<table>
            <thead>
              <tr>
                <th>${column}</th>
                <th>Visits</th>
                ${flags && html`<th>Flagged</th>`}
              </tr>
            </thead>
            <tbody>
              ${rows.map(
                (row) =>
                  html`<tr>
                    <td
                      ${
                        bars &&
                        html`class="bar"
                        style="--share:${((row.visits / most) * 100).toFixed(1)}%"`
                      }
                    >
                      ${row.label}
                    </td>
                    <td>${number(row.visits)}</td>
                    ${
                      flags &&
                      html`<td class="quiet">
                        ${row.flagged ? number(row.flagged) : ''}
                      </td>`
                    }
                  </tr>`
              )}
            </tbody>
          </table>`
    }
  </section>`;
}

async function dashboard(env: Env, query: Query, params: URLSearchParams) {
  const link = linker(params);
  const [line, sums, pages, sources, places, missing] = await Promise.all([
    trend(env.DB, query),
    summary(env.DB, query),
    topPages(env.DB, query),
    referrers(env.DB, query),
    countries(env.DB, query),
    query.path === null ? missingPages(env.DB, query) : [],
  ]);
  // GoatCounter's numbers carry no flags.
  const flags = query.source === 'visits';

  const body = html`<main>
    <h1>${query.site}</h1>
    ${filters(query, params, link)}
    ${narrowed(query, link, query.path && pages[0] ? pageTitle(pages[0]) : null)}
    ${totals(query, sums)}

    <h2>
      ${line.unit === 'week' ? 'Visits on a typical day, by week' : 'Visits a day'}
    </h2>
    ${trendChart(line, query.today)}
    ${
      query.path === null &&
      countTable(
        'Pages',
        'Page',
        pages.map((page) => ({
          ...page,
          label: html`<a href="${link({ path: page.path })}"
            >${pageTitle(page)}</a
          >`,
        })),
        flags
      )
    }
    ${
      query.ref === null &&
      countTable(
        'Referrers',
        'Site',
        sources
          .filter(({ ref }) => !isOwn(ref, query.site))
          .map((source) => ({
            ...source,
            label: html`<a href="${link({ ref: source.ref })}"
              >${source.ref || 'None sent'}</a
            >`,
          })),
        flags
      )
    }
    ${
      places &&
      countTable(
        'Countries',
        'Country',
        places.map((place) => ({
          ...place,
          label: html`${countryName(place.country)}`,
        })),
        flags
      )
    }
    ${
      query.path === null &&
      countTable(
        'Missing pages, latest first',
        'Address',
        missing
          .sort((a, b) => b.last.localeCompare(a.last))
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
        flags,
        false
      )
    }
  </main>`;
  return { body, script: chartScript(line, query.today) };
}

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

  const { searchParams } = new URL(request.url);
  const query = await readQuery(env.DB, searchParams);
  const problem = typeof query === 'string';
  const { body, script } = problem
    ? {
        body: html`<main>
          <p>${query}.</p>
          <p><a href="/">Show the last 30 days</a></p>
        </main>`,
        script: '',
      }
    : await dashboard(env, query, searchParams);

  const nonce = crypto.randomUUID();
  return new Response(
    `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Visits</title>
<style>${STYLE}</style>
</head>
<body>
${body.text}
<script nonce="${nonce}">${script}</script>
</body>
</html>`,
    {
      status: problem ? 400 : 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Robots-Tag': 'noindex',
      },
    }
  );
}
