import { addDays } from './days';
import { Query, rangeLength } from './query';
import { Counts, Source, visitsByDay } from './reports';

/** One step along the chart. A source that didn't cover it has null. */
export interface Point {
  from: string;
  to: string;
  visits: number | null;
  goatcounter: number | null;
}

export interface Trend {
  /** A day's visits, or the typical (median) day of each week. */
  unit: 'day' | 'week';
  points: Point[];
}

// Past this many days the daily line is mostly noise.
const MOST_DAILY_POINTS = 45;

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2
    ? sorted[middle]!
    : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

/**
 * Visits over the range from both sources, side by side. Weeks use the median
 * day, which ignores a day or two of a crawler walking the site; an average
 * shows those as a busy week.
 */
export async function trend(db: D1Database, query: Query): Promise<Trend> {
  const unit = rangeLength(query) > MOST_DAILY_POINTS ? 'week' : 'day';
  const { visits, goatcounter } = query.covered;

  const read = async (source: Source, first?: string, last?: string) => {
    if (!first || !last || first > query.to || last < query.from)
      return () => null;
    // The counters name referrers differently, so the other one would show a
    // false zero.
    if (query.ref !== null && source !== query.source) return () => null;
    const days = await visitsByDay(db, { ...query, source });
    const count = (day: string) => days.get(day)?.visits ?? 0;
    return (from: string, to: string) => {
      const counts: number[] = [];
      for (let day = from; day <= to; day = addDays(day, 1))
        if (day >= first && day <= last) counts.push(count(day));
      if (unit === 'day') return counts[0] ?? null;
      return counts.length >= 4 ? median(counts) : null;
    };
  };

  // A partly counted day would drag a median down, so weeks leave out today
  // and the day this counter started. GoatCounter's last day is always partial:
  // it is the day the export was made.
  const weekly = unit === 'week';
  const yesterday = addDays(query.today, -1);
  const [ours, theirs] = await Promise.all([
    read(
      'visits',
      visits ? addDays(visits.first, weekly ? 1 : 0) : undefined,
      weekly ? yesterday : query.today
    ),
    read(
      'goatcounter',
      goatcounter?.first,
      goatcounter ? addDays(goatcounter.last, -1) : undefined
    ),
  ]);

  const points: Point[] = [];
  const step = weekly ? 7 : 1;
  let to = weekly && query.to === query.today ? yesterday : query.to;
  while (to >= query.from) {
    const start = addDays(to, 1 - step);
    const from = start < query.from ? query.from : start;
    points.unshift({
      from,
      to,
      visits: ours(from, to),
      goatcounter: theirs(from, to),
    });
    to = addDays(from, -1);
  }
  return { unit, points };
}

export interface Summary extends Counts {
  /** Visits in the same number of days just before, when fully covered. */
  previous: number | null;
}

/** The range's totals, from its own source. */
export async function summary(db: D1Database, query: Query): Promise<Summary> {
  const length = rangeLength(query);
  const before = {
    ...query,
    from: addDays(query.from, -length),
    to: addDays(query.from, -1),
  };
  const covered = query.covered[query.source];
  const comparable =
    covered !== null && covered.first < before.from && covered.last >= query.to;
  const total = async (range: Query): Promise<Counts> => {
    const sum = { visits: 0, flagged: 0 };
    for (const day of (await visitsByDay(db, range)).values()) {
      sum.visits += day.visits;
      sum.flagged += day.flagged;
    }
    return sum;
  };
  const [now, previous] = await Promise.all([
    total(query),
    comparable ? total(before) : null,
  ]);
  return { ...now, previous: previous && previous.visits };
}
