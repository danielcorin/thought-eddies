// Visits are stored in UTC and reported by day in New York.
export const TIME_ZONE = 'America/New_York';

const calendar = new Intl.DateTimeFormat('en-CA', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** The New York day a UTC time falls on, as 2027-01-02. */
export const dayOf = (time: string | Date): string =>
  calendar.format(new Date(time));

export function addDays(day: string, count: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}

/** When a New York day starts, in UTC: 04:00 in summer, 05:00 in winter. */
export function startOfDay(day: string): string {
  const summer = `${day}T04:00:00Z`;
  return dayOf(summer) === day ? summer : `${day}T05:00:00Z`;
}

export function isDay(value: string | null): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return (
    !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value
  );
}
