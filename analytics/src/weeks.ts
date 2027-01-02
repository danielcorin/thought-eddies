import { addDays, dayOf } from './days';
import { coverage, Source, visitsByDay } from './reports';

export interface Week {
  start: string;
  visits: number | null; // null when this source didn't cover the week
  goatcounter: number | null;
}

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2
    ? sorted[middle]!
    : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

/**
 * Visits on a typical (median) day, for each of the last weeks. The median
 * ignores a day or two of a crawler walking the site, which an average shows
 * as a busy week.
 */
export async function typicalDays(
  db: D1Database,
  site: string,
  today: string,
  count: number
): Promise<Week[]> {
  const to = addDays(today, -1);
  const from = addDays(today, -7 * count);

  const read = async (source: Source) => {
    const covered = await coverage(db, site, source);
    if (!covered) return () => null;
    const days = await visitsByDay(db, { site, source, from, to });
    // Leave out days a source saw only part of: this counter's first day, and
    // the day GoatCounter's export was made.
    const first =
      source === 'visits'
        ? addDays(dayOf(covered.first), 1)
        : dayOf(covered.first);
    const last = source === 'visits' ? to : addDays(dayOf(covered.last), -1);
    return (week: string[]) => {
      const whole = week.filter((day) => day >= first && day <= last);
      return whole.length >= 4
        ? median(whole.map((day) => days.get(day) ?? 0))
        : null;
    };
  };

  const [visits, goatcounter] = await Promise.all([
    read('visits'),
    read('goatcounter'),
  ]);
  return Array.from({ length: count }, (_, i) => {
    const start = addDays(from, i * 7);
    const week = Array.from({ length: 7 }, (_, day) => addDays(start, day));
    return { start, visits: visits(week), goatcounter: goatcounter(week) };
  });
}
