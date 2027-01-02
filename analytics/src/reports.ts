import { addDays, dayOf, startOfDay } from './days';

/** Whose numbers: this Worker's own visits, or the imported history. */
export type Source = 'visits' | 'goatcounter';

export interface Range {
  site: string;
  source: Source;
  from: string; // New York days, both included
  to: string;
}

// The two tables answer the same questions through these expressions. Flagged
// visits are the ones that look automated, counted beside the rest.
const TABLES = {
  visits: {
    table: 'visits',
    time: 'at',
    visits: 'SUM(bot IS NULL)',
    flagged: 'SUM(bot IS NOT NULL)',
    source: "COALESCE(ref_host, '')",
    link: "COALESCE(ref_host || COALESCE(ref_path, ''), '')",
  },
  goatcounter: {
    table: 'goatcounter_hits',
    time: 'hour',
    visits: 'SUM(count)',
    flagged: '0',
    source: 'ref',
    link: 'ref',
  },
} satisfies Record<Source, Record<string, string>>;

function select<Row>(
  db: D1Database,
  range: Range,
  query: (t: (typeof TABLES)[Source], where: string) => string,
  ...more: string[]
): Promise<Row[]> {
  const t = TABLES[range.source];
  const where = `site = ?1 AND ${t.time} >= ?2 AND ${t.time} < ?3`;
  return db
    .prepare(query(t, where))
    .bind(
      range.site,
      startOfDay(range.from),
      startOfDay(addDays(range.to, 1)),
      ...more
    )
    .all<Row>()
    .then((result) => result.results);
}

interface Counts {
  visits: number;
  flagged: number;
}

export interface PathDays {
  path: string;
  title: string;
  missing: boolean;
  days: Record<string, number>;
  flagged: Record<string, number>;
}

/** Visits per path per day. */
export async function pathsByDay(
  db: D1Database,
  range: Range
): Promise<PathDays[]> {
  const rows = await select<
    Counts & { path: string; missing: number; hour: string; title: string }
  >(
    db,
    range,
    // SQLite takes `title` from the row that holds the MAX.
    (t, where) =>
      `SELECT path, missing, substr(${t.time}, 1, 13) AS hour, title,
              MAX(${t.time}), ${t.visits} AS visits, ${t.flagged} AS flagged
       FROM ${t.table} WHERE ${where}
       GROUP BY path, missing, hour ORDER BY hour`
  );
  const paths = new Map<string, PathDays>();
  const days = new Map<string, string>();
  for (const row of rows) {
    const key = `${row.missing} ${row.path}`;
    let entry = paths.get(key);
    if (!entry) {
      entry = {
        path: row.path,
        title: '',
        missing: row.missing === 1,
        days: {},
        flagged: {},
      };
      paths.set(key, entry);
    }
    entry.title = row.title || entry.title;
    let day = days.get(row.hour);
    if (!day) days.set(row.hour, (day = dayOf(`${row.hour}:00:00Z`)));
    if (row.visits) entry.days[day] = (entry.days[day] ?? 0) + row.visits;
    if (row.flagged)
      entry.flagged[day] = (entry.flagged[day] ?? 0) + row.flagged;
  }
  return [...paths.values()];
}

export type Referrer = Counts & { ref: string };

/** Where visits came from. An empty `ref` means the browser sent none. */
export const referrers = (db: D1Database, range: Range): Promise<Referrer[]> =>
  select(
    db,
    range,
    (t, where) =>
      `SELECT ${t.source} AS ref, ${t.visits} AS visits, ${t.flagged} AS flagged
       FROM ${t.table} WHERE ${where}
       GROUP BY ref ORDER BY visits DESC, flagged DESC, ref`
  );

export type PageCount = Counts & { path: string; title: string };

/** The pages one referrer sent people to. */
export const referrerPages = (
  db: D1Database,
  range: Range,
  ref: string
): Promise<PageCount[]> =>
  select(
    db,
    range,
    (t, where) =>
      `SELECT path, title, MAX(${t.time}), ${t.visits} AS visits, ${t.flagged} AS flagged
       FROM ${t.table} WHERE ${where} AND ${t.source} = ?4
       GROUP BY path ORDER BY visits DESC, flagged DESC, path`,
    ref
  ).then((rows) => (rows as PageCount[]).map(pageCount));

/** The most visited pages that exist. */
export const topPages = (
  db: D1Database,
  range: Range,
  limit: number
): Promise<PageCount[]> =>
  select(
    db,
    range,
    (t, where) =>
      `SELECT path, title, MAX(${t.time}), ${t.visits} AS visits, ${t.flagged} AS flagged
       FROM ${t.table} WHERE ${where} AND missing = 0
       GROUP BY path ORDER BY visits DESC, flagged DESC, path LIMIT ${limit}`
  ).then((rows) => (rows as PageCount[]).map(pageCount));

const pageCount = ({ path, title, visits, flagged }: PageCount): PageCount => ({
  path,
  title,
  visits,
  flagged,
});

export interface MissingPage extends Counts {
  path: string;
  last: string;
  referrers: Referrer[];
}

/** Addresses that led to the 404 page, with what linked to them. */
export async function missingPages(
  db: D1Database,
  range: Range
): Promise<MissingPage[]> {
  const rows = await select<Referrer & { path: string; last: string }>(
    db,
    range,
    (t, where) =>
      `SELECT path, ${t.link} AS ref, MAX(${t.time}) AS last,
              ${t.visits} AS visits, ${t.flagged} AS flagged
       FROM ${t.table} WHERE ${where} AND missing = 1
       GROUP BY path, ref ORDER BY visits DESC, flagged DESC, ref`
  );
  const pages = new Map<string, MissingPage>();
  for (const { path, last, ...referrer } of rows) {
    let page = pages.get(path);
    if (!page) {
      page = { path, last, visits: 0, flagged: 0, referrers: [] };
      pages.set(path, page);
    }
    page.visits += referrer.visits;
    page.flagged += referrer.flagged;
    if (last > page.last) page.last = last;
    page.referrers.push(referrer);
  }
  return [...pages.values()].sort(
    (a, b) => b.visits - a.visits || b.flagged - a.flagged
  );
}

/** Visits to pages that exist, for each day in the range. */
export async function visitsByDay(
  db: D1Database,
  range: Range
): Promise<Map<string, number>> {
  const rows = await select<{ hour: string; visits: number }>(
    db,
    range,
    (t, where) =>
      `SELECT substr(${t.time}, 1, 13) AS hour, ${t.visits} AS visits
       FROM ${t.table} WHERE ${where} AND missing = 0 GROUP BY hour`
  );
  const days = new Map<string, number>();
  for (const { hour, visits } of rows) {
    const day = dayOf(`${hour}:00:00Z`);
    days.set(day, (days.get(day) ?? 0) + visits);
  }
  return days;
}

/** The first and last times a source has anything for, or null. */
export async function coverage(
  db: D1Database,
  site: string,
  source: Source
): Promise<{ first: string; last: string } | null> {
  const { table, time } = TABLES[source];
  const edge = (order: 'ASC' | 'DESC') =>
    db
      .prepare(
        `SELECT ${time} AS time FROM ${table} WHERE site = ? ORDER BY ${time} ${order} LIMIT 1`
      )
      .bind(site)
      .first<string>('time');
  const [first, last] = await Promise.all([edge('ASC'), edge('DESC')]);
  return first && last ? { first, last } : null;
}
