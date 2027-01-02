import { html, Html } from './html';
import { Week } from './weeks';

const SERIES = [
  { key: 'goatcounter', name: 'GoatCounter' },
  { key: 'visits', name: 'This counter' },
] as const;

export const shortDate = (day: string, year = false): string =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', {
    timeZone: 'UTC',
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

// The lines are an SVG stretched to fit; the labels are HTML placed by
// percentage, so text stays the same size on a phone.
export function weeksChart(weeks: Week[]): Html {
  const shown = SERIES.filter(({ key }) => weeks.some((w) => w[key] !== null));
  const { top, step } = scale(
    Math.max(...weeks.flatMap((w) => SERIES.map(({ key }) => w[key] ?? 0)))
  );
  const x = (i: number) => (i / (weeks.length - 1)) * 100;
  const y = (value: number) => 100 - (value / top) * 100;
  const gridlines = Array.from({ length: top / step + 1 }, (_, i) => i * step);

  const line = (key: (typeof SERIES)[number]['key']) => {
    let drawing = false;
    const path = weeks.map((week, i) => {
      const value = week[key];
      if (value === null) return ((drawing = false), '');
      const command = drawing ? 'L' : 'M';
      drawing = true;
      // A lone week draws as a dot: a zero-length line with round caps.
      return `${command}${x(i).toFixed(2)} ${y(value).toFixed(2)}h0`;
    });
    return html`<path class="${key}" d="${path.join('')}" />`;
  };

  // Name a month where it starts, skipping ones too close to an edge.
  const months = weeks.flatMap(({ start }, i) => {
    const month = new Date(`${start}T00:00:00Z`);
    const starts =
      i > 0 && start.slice(0, 7) !== weeks[i - 1]!.start.slice(0, 7);
    if (!starts || month.getUTCMonth() % 2 || i > weeks.length - 3) return [];
    const name = month.toLocaleDateString('en-US', {
      timeZone: 'UTC',
      month: 'short',
    });
    return [html`<span style="left:${x(i).toFixed(2)}%">${name}</span>`];
  });

  const firstCounted = weeks.findIndex((w) => w.visits !== null);
  const switched = firstCounted > 0 && shown.length === 2;

  return html`<figure id="weeks">
    <p class="readout" aria-live="off">
      <span data-week></span>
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
          html`<div
            class="switch"
            style="left:${x(firstCounted).toFixed(2)}%"
          ></div>`
        }
        <svg
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          role="img"
          aria-label="Visits on a typical day, by week. The table below has the numbers."
        >
          ${shown.map(({ key }) => line(key))}
        </svg>
        <div class="cursor" hidden></div>
      </div>
    </div>
    <div class="months">${months}</div>
    <details>
      <summary>Weeks as a table</summary>
      <table>
        <thead>
          <tr>
            <th>Week of</th>
            ${shown.map(({ name }) => html`<th>${name}</th>`)}
          </tr>
        </thead>
        <tbody>
          ${weeks
            .map(
              (week) =>
                html`<tr>
                  <td>${shortDate(week.start, true)}</td>
                  ${shown.map(({ key }) => html`<td>${week[key] ?? '–'}</td>`)}
                </tr>`
            )
            .reverse()}
        </tbody>
      </table>
    </details>
  </figure>`;
}

/** Shows the week under the pointer in the line above the chart. */
export const chartScript = (weeks: Week[]): string => `
const weeks = ${JSON.stringify(
  weeks.map((w) => ({ ...w, label: `Week of ${shortDate(w.start)}` }))
)};
const figure = document.getElementById('weeks');
const area = figure.querySelector('.area');
const cursor = figure.querySelector('.cursor');
const show = (i) => {
  figure.querySelector('[data-week]').textContent = weeks[i].label;
  for (const el of figure.querySelectorAll('[data-value]'))
    el.textContent = weeks[i][el.dataset.value] ?? '–';
};
const last = weeks.length - 1;
show(last);
const plot = figure.querySelector('.plot');
plot.addEventListener('pointermove', (event) => {
  const box = area.getBoundingClientRect();
  const i = Math.min(last, Math.max(0, Math.round(((event.clientX - box.left) / box.width) * last)));
  cursor.hidden = false;
  cursor.style.left = (i / last) * 100 + '%';
  show(i);
});
plot.addEventListener('pointerleave', () => { cursor.hidden = true; show(last); });
`;
