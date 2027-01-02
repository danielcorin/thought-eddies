import { html, Html } from './html';
import { Point, Trend } from './trend';

const SERIES = [
  { key: 'goatcounter', name: 'GoatCounter' },
  { key: 'visits', name: 'This counter' },
] as const;

const MOST_LABELS = 6;

const format = (day: string, options: Intl.DateTimeFormatOptions): string =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', {
    timeZone: 'UTC',
    ...options,
  });

export const shortDate = (day: string, year = false): string =>
  format(day, {
    month: 'short',
    day: 'numeric',
    ...(year && { year: 'numeric' }),
  });

/** A round axis top and its step, for about three gridlines. */
function scale(highest: number): { top: number; step: number } {
  const rough = Math.max(highest, 3) / 3;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].find((n) => n * power >= rough)! * power;
  return { top: Math.ceil(Math.max(highest, 3) / step) * step, step };
}

const position = (i: number, count: number): number =>
  count > 1 ? (i / (count - 1)) * 100 : 50;

/** Every nth item, so that few enough are left to fit under the chart. */
const thin = <T>(items: T[]): T[] => {
  const every = Math.ceil(items.length / MOST_LABELS);
  return items.filter((_, i) => i % every === 0);
};

/** Days along a daily chart, or the months that start along a weekly one. */
function axisLabels({ unit, points }: Trend): { i: number; text: string }[] {
  if (unit === 'day')
    return thin(
      points.map(({ from }, i) => ({ i, text: shortDate(from) }))
    ).filter(({ i }) => i === points.length - 1 || i < points.length - 2);
  const starts = points.flatMap(({ from }, i) => {
    const month = from.slice(0, 7);
    if (i === 0 || month === points[i - 1]!.from.slice(0, 7)) return [];
    if (i > points.length - 3) return [];
    const january = month.endsWith('-01');
    return [
      {
        i,
        text: format(from, january ? { year: 'numeric' } : { month: 'short' }),
      },
    ];
  });
  // Over a few years, only the years fit.
  const years = starts.filter(({ text }) => /^\d+$/.test(text));
  return years.length > 1 ? years : thin(starts);
}

function pointLabel(point: Point, unit: Trend['unit'], today: string): string {
  if (unit === 'week') return `Week of ${shortDate(point.from, true)}`;
  if (point.from === today) return 'Today so far';
  return format(point.from, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
}

// The lines are an SVG stretched to fit; the labels are HTML placed by
// percentage, so text stays the same size on a phone.
export function trendChart(trend: Trend, today: string): Html {
  const { unit, points } = trend;
  const shown = SERIES.filter(({ key }) => points.some((p) => p[key] !== null));
  if (shown.length === 0)
    return html`<p class="quiet">
      ${points.length === 0 ? 'Nothing to chart yet.' : 'No numbers for these days.'}
    </p>`;

  const { top, step } = scale(
    Math.max(...points.flatMap((p) => SERIES.map(({ key }) => p[key] ?? 0)))
  );
  const x = (i: number) => position(i, points.length).toFixed(2);
  const y = (value: number) => (100 - (value / top) * 100).toFixed(2);
  const gridlines = Array.from({ length: top / step + 1 }, (_, i) => i * step);

  const line = (key: (typeof SERIES)[number]['key']) => {
    const value = (i: number) => points[i]?.[key] ?? null;
    let path = '';
    let dots = '';
    points.forEach((_, i) => {
      const now = value(i);
      if (now === null) return;
      const at = `${x(i)} ${y(now)}`;
      const joined = value(i - 1) !== null;
      path += `${joined ? 'L' : 'M'}${at}`;
      // A point with no neighbors has no line, so it needs a dot.
      if (!joined && value(i + 1) === null) dots += `M${at}h0`;
    });
    return html`<path class="${key}" d="${path}" />${
        dots && html`<path class="${key} dot" d="${dots}" />`
      }`;
  };

  const firstCounted = points.findIndex((p) => p.visits !== null);
  const switched = firstCounted > 0 && shown.length === 2;

  return html`<figure id="trend">
    <p class="readout">
      <span data-label></span>
      ${shown.map(
        ({ key, name }) =>
          html`<span
            ><i class="${key}"></i>${name} <b data-value="${key}"></b
          ></span>`
      )}
    </p>
    <div class="plot">
      ${gridlines.map(
        (value) =>
          html`<div class="grid" style="top:${y(value)}%">
            <span>${value}</span>
          </div>`
      )}
      <div class="area">
        ${
          switched &&
          html`<div class="switch" style="left:${x(firstCounted)}%"></div>`
        }
        <svg
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          role="img"
          aria-label="Visits over time. The table below has the numbers."
        >
          ${shown.map(({ key }) => line(key))}
        </svg>
        <div class="cursor" hidden></div>
      </div>
    </div>
    <div class="axis">
      ${axisLabels(trend).map(
        ({ i, text }) =>
          // A label at the right edge ends there instead of starting there.
          html`<span
            style="${i > 0 && i === points.length - 1 ? 'right:0' : `left:${x(i)}%`}"
            >${text}</span
          >`
      )}
    </div>
    <details>
      <summary>Show the numbers</summary>
      <table>
        <thead>
          <tr>
            <th>${unit === 'week' ? 'Week' : 'Day'}</th>
            ${shown.map(({ name }) => html`<th>${name}</th>`)}
          </tr>
        </thead>
        <tbody>
          ${points
            .map(
              (point) =>
                html`<tr>
                  <td>${pointLabel(point, unit, today)}</td>
                  ${shown.map(({ key }) => html`<td>${point[key] ?? '–'}</td>`)}
                </tr>`
            )
            .reverse()}
        </tbody>
      </table>
    </details>
  </figure>`;
}

/** Shows the day or week under the pointer in the line above the chart. */
export const chartScript = ({ unit, points }: Trend, today: string): string => `
const figure = document.getElementById('trend');
if (figure) {
  const points = ${JSON.stringify(
    points.map((p) => ({ ...p, label: pointLabel(p, unit, today) }))
  )};
  const area = figure.querySelector('.area');
  const cursor = figure.querySelector('.cursor');
  const plot = figure.querySelector('.plot');
  const last = points.length - 1;
  const show = (i) => {
    figure.querySelector('[data-label]').textContent = points[i].label;
    for (const el of figure.querySelectorAll('[data-value]'))
      el.textContent = points[i][el.dataset.value] ?? '–';
  };
  // At rest, the latest point that has every line, or else the latest.
  const keys = [...figure.querySelectorAll('[data-value]')].map((el) => el.dataset.value);
  const full = points.findLastIndex((p) => keys.every((key) => p[key] !== null));
  const rest = full < 0 ? last : full;
  show(rest);
  plot.addEventListener('pointermove', (event) => {
    const box = area.getBoundingClientRect();
    const i = Math.min(last, Math.max(0, Math.round(((event.clientX - box.left) / box.width) * last)));
    cursor.hidden = false;
    cursor.style.left = (last ? (i / last) * 100 : 50) + '%';
    show(i);
  });
  plot.addEventListener('pointerleave', () => { cursor.hidden = true; show(rest); });
}
`;
