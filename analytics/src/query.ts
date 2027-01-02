import { addDays, dayOf, isDay } from './days';
import { DEFAULT_SITE } from './env';
import { coverage, Coverage, Range, Source } from './reports';

/** What the page and the API were asked for, with the defaults filled in. */
export interface Query extends Range {
  today: string;
  /** The days each source has numbers for, or null when it has none. */
  covered: Record<Source, Coverage | null>;
}

const DEFAULT_DAYS = 30;
const MAX_DAYS = 3660;

const daysBetween = (from: string, to: string): number =>
  (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;

function daysCovered(range: { from: string; to: string }, by: Coverage | null) {
  if (!by) return 0;
  const from = range.from > by.first ? range.from : by.first;
  const to = range.to < by.last ? range.to : by.last;
  return Math.max(0, daysBetween(from, to));
}

/**
 * Reads the filters: `from` and `to`, or `days` (a number, or `all`), then
 * `source`, `path`, and `ref`. Without a `source` it picks the one that covers
 * more of the range. Returns a message when a filter makes no sense.
 */
export async function readQuery(
  db: D1Database,
  params: URLSearchParams,
  now = new Date()
): Promise<Query | string> {
  const today = dayOf(now);
  const site = params.get('site') || DEFAULT_SITE;
  const [visits, goatcounter] = await Promise.all([
    coverage(db, site, 'visits'),
    coverage(db, site, 'goatcounter'),
  ]);
  // This counter covers today too, even before today's first visit.
  const covered = {
    visits: visits && { first: visits.first, last: today },
    goatcounter,
  };

  let from = params.get('from');
  let to = params.get('to');
  const days = params.get('days') || (from || to ? null : `${DEFAULT_DAYS}`);
  if (days !== null) {
    if (from || to) return 'Use days, or from and to, but not both';
    to = today;
    if (days === 'all') {
      const firsts = [visits?.first, goatcounter?.first];
      from = firsts.filter((day) => day !== undefined).sort()[0] ?? today;
    } else {
      const count = Number(days);
      if (!Number.isInteger(count) || count < 1 || count > MAX_DAYS)
        return `days must be a whole number from 1 to ${MAX_DAYS}, or all`;
      from = addDays(today, 1 - count);
    }
  }
  if (!isDay(from) || !isDay(to))
    return 'from and to must both be days, such as 2027-01-02';
  if (from > to) return 'from must not be after to';
  if (from > today) return 'from must not be in the future';
  if (to > today) to = today;
  if (daysBetween(from, to) > MAX_DAYS)
    return `The range must be at most ${MAX_DAYS} days`;

  let source = params.get('source') || 'auto';
  if (source === 'auto')
    source =
      daysCovered({ from, to }, covered.goatcounter) >
      daysCovered({ from, to }, covered.visits)
        ? 'goatcounter'
        : 'visits';
  if (source !== 'visits' && source !== 'goatcounter')
    return 'source must be visits, goatcounter, or auto';

  return {
    site,
    source,
    from,
    to,
    path: params.get('path') || null,
    // An empty ref is a real value: visits whose browser sent none.
    ref: params.get('ref'),
    today,
    covered,
  };
}

export const rangeLength = ({ from, to }: Range): number =>
  daysBetween(from, to);
