import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
} from 'react';
import {
  quantile,
  scaleLinear,
  scaleSqrt,
  scaleUtc,
  utcMonth,
  utcWeek,
  utcYear,
} from 'd3';

// Data written by scripts/sync_project_timeline.py. Projects without a public
// repository have no name, url, or page: only a category and their activity.
export interface TimelineProject {
  category: number;
  name?: string;
  url?: string;
  page?: string;
  first: string;
  last: string;
  commits: number;
  added: number;
  deleted: number;
  weeks: [number, number, number, number][]; // [week, commits, added, deleted]
}

export interface TimelineData {
  asOf: string;
  weekEpoch: string;
  categories: string[];
  projects: TimelineProject[];
}

// A dated event drawn as a labeled line across the chart.
export interface TimelineMilestone {
  date: string;
  label: string;
}

type Week = [number, number, number, number];
type Range = 'all' | '2y' | '1y';
type Sort = 'first' | 'category' | 'commits' | 'added';

// A named project gets its own row; private projects are summed into one band
// per category, so every row says something a reader can use.
interface Row {
  kind: 'project' | 'band';
  category: number;
  name?: string;
  href?: string;
  count: number; // projects in the row: 1, or the band's private projects
  f: Date;
  l: Date;
  commits: number;
  added: number;
  deleted: number;
  byWeek: Map<number, Week>;
  active: Map<number, number>; // projects with commits, by week
  y: number; // vertical center
  h: number; // height
}

type Hover =
  | { kind: 'row'; index: number; week: number; x: number; y: number }
  | { kind: 'week'; week: number; x: number; y: number };

const RANGES: [Range, string][] = [
  ['all', 'All years'],
  ['2y', 'Last 2 years'],
  ['1y', 'Last 12 months'],
];
const SORTS: [Sort, string][] = [
  ['first', 'First commit'],
  ['category', 'Category'],
  ['commits', 'Commits'],
  ['added', 'Lines added'],
];
const DAY = 864e5;
const NARROW = 640; // below this the chart keeps a minimum width and scrolls sideways
const ROW = 14;
const BAND = 24;
const STRIP = 30;
const MAX_TIP_ROWS = 8;
const MIN_ZOOM_WEEKS = 4;
const DRAG_THRESHOLD = 4; // px; a shorter press is a click, which resets the zoom
const MARGINS = {
  wide: { left: 150, right: 136, top: 16 },
  narrow: { left: 104, right: 112, top: 16 },
};

const parse = (s: string) => new Date(`${s}T00:00:00Z`);
const num = new Intl.NumberFormat('en-US');
const compact = new Intl.NumberFormat('en-US', {
  notation: 'compact',
  maximumFractionDigits: 1,
});
const dateFormat = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});
const monthFormat = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  timeZone: 'UTC',
});
const dayFormat = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});
const fmt = (d: Date) => dateFormat.format(d);
const lines = (v: number) =>
  v >= 1000 ? compact.format(v).toLowerCase() : String(v);
const plural = (n: number, word: string) =>
  `${num.format(n)} ${word}${n === 1 ? '' : 's'}`;
const color = (category: number) => `var(--pt-cat-${category})`;

export default function ProjectTimeline({
  data,
  milestones = [],
}: {
  data: TimelineData;
  milestones?: TimelineMilestone[];
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(960);
  const [range, setRange] = useState<Range>('all');
  const [sort, setSort] = useState<Sort>('first');
  const [hover, setHover] = useState<Hover | null>(null);
  // Dragging across the chart zooms to that span of weeks; a click resets it.
  const [zoom, setZoom] = useState<[Date, Date] | null>(null);
  const [drag, setDrag] = useState<{ x0: number; x1: number } | null>(null);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    if (el.clientWidth < NARROW) setRange('1y'); // phones open on the most recent year
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const epoch = useMemo(() => parse(data.weekEpoch), [data]);
  const asOf = useMemo(() => parse(data.asOf), [data]);
  const weekDate = (w: number) => new Date(epoch.getTime() + w * 7 * DAY);

  const projects = useMemo(
    () =>
      data.projects.map((p) => ({
        ...p,
        f: parse(p.first),
        l: parse(p.last),
      })),
    [data]
  );
  // "All years" reaches back far enough to show every milestone too.
  const earliest = useMemo(
    () =>
      [
        ...projects.map((p) => p.f),
        ...milestones.map((m) => parse(m.date)),
      ].reduce((a, d) => (d < a ? d : a), asOf),
    [projects, milestones, asOf]
  );

  const start = zoom
    ? zoom[0]
    : range === 'all'
      ? utcMonth.floor(earliest)
      : utcMonth.floor(
          new Date(asOf.getTime() - (range === '2y' ? 730 : 365) * DAY)
        );
  const end = zoom ? zoom[1] : utcMonth.ceil(new Date(asOf.getTime() + DAY));

  const W = Math.max(width, NARROW);
  const MARGIN = width < NARROW ? MARGINS.narrow : MARGINS.wide;
  const x = scaleUtc([start, end], [MARGIN.left, W - MARGIN.right]);
  // Labels that would overlap move down a lane.
  const laneEnds: number[] = [];
  const visibleMilestones = milestones
    .map((m) => ({ ...m, d: parse(m.date) }))
    .filter((m) => m.d >= start && m.d <= asOf && m.d < end)
    .sort((a, b) => +a.d - +b.d)
    .map((m) => {
      const left = x(m.d);
      let lane = laneEnds.findIndex((end) => end < left);
      if (lane === -1) lane = laneEnds.length;
      laneEnds[lane] = left + 4 + m.label.length * 4.8 + 6;
      return { ...m, lane };
    });
  const MILESTONE_LANE = 12;
  const s1 =
    MARGIN.top +
    12 +
    (laneEnds.length ? laneEnds.length * MILESTONE_LANE + 2 : 0);
  const s2 = s1 + STRIP + 16;
  const rowsTop = s2 + STRIP + 22;

  const { rows, bandsTop, H } = useMemo(() => {
    const visible = projects.filter((p) => p.l >= start && p.f < end);
    const named = visible.filter((p) => p.name);
    const order: Record<
      Sort,
      (a: (typeof visible)[number], b: (typeof visible)[number]) => number
    > = {
      first: (a, b) => +a.f - +b.f,
      category: (a, b) => a.category - b.category || +a.f - +b.f,
      commits: (a, b) => b.commits - a.commits,
      added: (a, b) => b.added - a.added,
    };
    const rows: Row[] = [];
    let y = rowsTop;
    for (const p of [...named].sort(order[sort])) {
      rows.push({
        kind: 'project',
        category: p.category,
        name: p.name,
        href: p.page ?? p.url,
        count: 1,
        f: p.f,
        l: p.l,
        commits: p.commits,
        added: p.added,
        deleted: p.deleted,
        byWeek: new Map(p.weeks.map((w) => [w[0], w])),
        active: new Map(p.weeks.map((w) => [w[0], 1])),
        y: y + ROW / 2,
        h: ROW,
      });
      y += ROW;
    }
    const bandsTop = y + (named.length ? 22 : 0);
    y = bandsTop;
    data.categories.forEach((_, c) => {
      const members = visible.filter((p) => !p.name && p.category === c);
      if (!members.length) return;
      const byWeek = new Map<number, Week>();
      const active = new Map<number, number>();
      for (const p of members) {
        for (const [w, commits, added, deleted] of p.weeks) {
          const k = byWeek.get(w) ?? [w, 0, 0, 0];
          k[1] += commits;
          k[2] += added;
          k[3] += deleted;
          byWeek.set(w, k);
          active.set(w, (active.get(w) ?? 0) + 1);
        }
      }
      rows.push({
        kind: 'band',
        category: c,
        count: members.length,
        f: new Date(Math.min(...members.map((p) => +p.f))),
        l: new Date(Math.max(...members.map((p) => +p.l))),
        commits: members.reduce((a, p) => a + p.commits, 0),
        added: members.reduce((a, p) => a + p.added, 0),
        deleted: members.reduce((a, p) => a + p.deleted, 0),
        byWeek,
        active,
        y: y + BAND / 2,
        h: BAND,
      });
      y += BAND;
    });
    return { rows, bandsTop, H: y + 8 };
  }, [projects, sort, +start, +end, rowsTop, data.categories]);

  const scales = useMemo(() => {
    const projectWeeks = rows
      .filter((r) => r.kind === 'project')
      .flatMap((r) => [...r.byWeek.values()]);
    const added = projectWeeks
      .map((w) => w[2])
      .filter((v) => v > 0)
      .sort((a, b) => a - b);
    const cap = quantile(added, 0.99) ?? 1;
    const bandMax = Math.max(
      1,
      ...rows
        .filter((r) => r.kind === 'band')
        .flatMap((r) => [...r.byWeek.values()].map((w) => w[1]))
    );
    return {
      bud: scaleSqrt(
        [1, Math.max(1, ...projectWeeks.map((w) => w[1]))],
        [1.4, 4.6]
      ),
      halo: scaleSqrt([0, cap], [0, 9]).clamp(true),
      band: scaleSqrt([0, bandMax], [0, BAND - 6]),
    };
  }, [rows]);

  const weekOf = (d: Date) => Math.floor((+d - +epoch) / (7 * DAY));
  const firstWeek = weekOf(start);
  const lastWeek = Math.min(
    Math.max(0, ...projects.flatMap((p) => p.weeks.map((w) => w[0]))),
    Math.ceil((+end - +epoch) / (7 * DAY)) - 1
  );
  // A zoom is snapped to whole weeks, so its first week starts at the left edge.
  const weekFloor = zoom ? firstWeek : firstWeek - 1;
  const weekX = (w: number) => x(weekDate(w));
  const barWidth = Math.max(1, weekX(1) - weekX(0) - 0.6);
  const spanDays = (+end - +start) / DAY;
  const ticks = x.ticks(
    spanDays > 3 * 365
      ? utcYear.every(1)!
      : spanDays > 540
        ? utcMonth.every(3)!
        : spanDays > 150
          ? utcMonth.every(1)!
          : utcWeek.every(spanDays > 60 ? 2 : 1)!
  );
  const tickLabel = (t: Date) =>
    t.getUTCMonth() === 0 && t.getUTCDate() === 1
      ? String(t.getUTCFullYear())
      : t.getUTCDate() === 1
        ? monthFormat.format(t)
        : dayFormat.format(t);

  // Weekly totals by category for the two strips.
  const totals = useMemo(() => {
    const weeks = new Map<
      number,
      { w: number; commits: number[]; added: number[] }
    >();
    for (let w = Math.max(0, firstWeek); w <= lastWeek; w++) {
      weeks.set(w, {
        w,
        commits: data.categories.map(() => 0),
        added: data.categories.map(() => 0),
      });
    }
    for (const p of projects) {
      for (const [w, commits, added] of p.weeks) {
        const t = weeks.get(w);
        if (!t) continue;
        t.commits[p.category] += commits;
        t.added[p.category] += added;
      }
    }
    return weeks;
  }, [projects, firstWeek, lastWeek, data.categories]);

  const svgX = (clientX: number, svg: SVGSVGElement) =>
    clientX - svg.getBoundingClientRect().left;
  const weekAt = (clientX: number, svg: SVGSVGElement) => {
    const w = weekOf(x.invert(svgX(clientX, svg)));
    return Math.min(lastWeek, Math.max(Math.max(0, firstWeek), w));
  };
  const plotX = (px: number) =>
    Math.min(W - MARGIN.right, Math.max(MARGIN.left, px));

  // Mouse and pen only: a finger keeps scrolling the chart sideways on phones.
  const onDragStart = (e: PointerEvent<SVGSVGElement>) => {
    if (e.pointerType === 'touch' || e.button !== 0) return;
    if ((e.target as Element).closest('a')) return; // project names stay links
    e.preventDefault(); // no text selection while dragging
    e.currentTarget.setPointerCapture(e.pointerId);
    const px = plotX(svgX(e.clientX, e.currentTarget));
    setDrag({ x0: px, x1: px });
    setHover(null);
  };
  const onDragMove = (e: PointerEvent<SVGSVGElement>) => {
    if (!drag) return;
    setDrag({ ...drag, x1: plotX(svgX(e.clientX, e.currentTarget)) });
  };
  const onDragEnd = () => {
    if (!drag) return;
    setDrag(null);
    if (Math.abs(drag.x1 - drag.x0) < DRAG_THRESHOLD) {
      setZoom(null);
      return;
    }
    let a = weekOf(x.invert(Math.min(drag.x0, drag.x1)));
    let b = weekOf(x.invert(Math.max(drag.x0, drag.x1))) + 1;
    if (b - a < MIN_ZOOM_WEEKS) {
      a = Math.round((a + b - MIN_ZOOM_WEEKS) / 2);
      b = a + MIN_ZOOM_WEEKS;
    }
    setZoom([weekDate(a), weekDate(b)]);
  };
  // The tooltip is fixed to the viewport, outside the scrolling chart, so it is never clipped.
  const onWeek = (e: PointerEvent<SVGElement>) =>
    setHover({
      kind: 'week',
      week: weekAt(e.clientX, e.currentTarget.ownerSVGElement!),
      x: e.clientX,
      y: e.clientY,
    });
  const onRow = (e: PointerEvent<SVGElement>, index: number) =>
    setHover({
      kind: 'row',
      index,
      week: weekAt(e.clientX, e.currentTarget.ownerSVGElement!),
      x: e.clientX,
      y: e.clientY,
    });

  const hoverWeek = hover?.week;
  const hovered = hover?.kind === 'row' ? rows[hover.index] : null;

  const strip = (top: number, key: 'commits' | 'added', title: string) => {
    const field = key === 'commits' ? 1 : 2;
    let max = 1;
    for (const t of totals.values())
      max = Math.max(
        max,
        t[key].reduce((a, b) => a + b, 0)
      );
    const y = scaleLinear([0, max], [0, STRIP]);
    return (
      <g>
        <text
          className="pt-strip-title"
          x={MARGIN.left - 10}
          y={top + STRIP / 2}
          dy="-0.2em"
          textAnchor="end"
        >
          {title}
        </text>
        <text
          className="pt-muted"
          x={MARGIN.left - 10}
          y={top + STRIP / 2}
          dy="1em"
          textAnchor="end"
        >
          per week
        </text>
        <line
          className="pt-baseline"
          x1={MARGIN.left}
          x2={W - MARGIN.right}
          y1={top + STRIP}
          y2={top + STRIP}
        />
        <g className="pt-bars">
          {[...totals.values()].map((t) => {
            let acc = 0;
            return t[key].map((v, c) => {
              if (!v) return null;
              const h = y(v);
              acc += h;
              return (
                <rect
                  key={`${t.w}-${c}`}
                  x={weekX(t.w)}
                  width={barWidth}
                  y={top + STRIP - acc}
                  height={h}
                  fill={color(c)}
                />
              );
            });
          })}
        </g>
        {/* The hovered row's share of each week, drawn at full strength over the dimmed bars. */}
        {hovered &&
          [...hovered.byWeek.values()].map((k) => {
            const t = totals.get(k[0]);
            if (!t || !k[field]) return null;
            const below = t[key]
              .slice(0, hovered.category)
              .reduce((a, b) => a + b, 0);
            const h = Math.max(1, y(k[field]));
            return (
              <rect
                key={k[0]}
                className="pt-share"
                x={weekX(k[0])}
                width={barWidth}
                y={top + STRIP - y(below) - h}
                height={h}
                fill={color(hovered.category)}
              />
            );
          })}
        <rect
          x={MARGIN.left}
          y={top}
          width={W - MARGIN.left - MARGIN.right}
          height={STRIP}
          fill="transparent"
          onPointerMove={onWeek}
        />
      </g>
    );
  };

  return (
    <div className="pt">
      <div className="pt-controls">
        <div className="pt-segmented" role="group" aria-label="Time range">
          {RANGES.map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={range === key}
              onClick={() => {
                setRange(key);
                setZoom(null);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <label>
          Sort{' '}
          <select
            value={sort}
            onChange={(e) => setSort(e.target.value as Sort)}
          >
            {SORTS.map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <span className="pt-zoom-hint">
          {zoom
            ? `${fmt(zoom[0])} – ${fmt(new Date(+zoom[1] - DAY))} · Click to reset`
            : 'Drag across the chart to zoom'}
        </span>
      </div>
      <ul className="pt-legend">
        {data.categories.map((c, i) => (
          <li key={c}>
            <i style={{ background: color(i) }} />
            {c}
          </li>
        ))}
        <li className="pt-key">
          <svg width="20" height="14" aria-hidden="true">
            <circle
              cx="10"
              cy="7"
              r="6.5"
              fill="var(--color-ink-light)"
              fillOpacity="0.25"
            />
            <circle cx="10" cy="7" r="2.6" fill="var(--color-ink-light)" />
          </svg>
          Each dot is a week of commits; its halo is lines added.
        </li>
      </ul>

      <div className="pt-scroll" ref={wrap}>
        <svg
          width={W}
          height={H}
          className={hovered ? 'pt-dim' : undefined}
          role="img"
          aria-label="Project timeline"
          onPointerLeave={() => setHover(null)}
          onPointerDown={onDragStart}
          onPointerMove={onDragMove}
          onPointerUp={onDragEnd}
          onPointerCancel={() => setDrag(null)}
        >
          {rows.map((r, i) =>
            r.kind === 'project' && i % 2 ? (
              <rect
                key={i}
                className="pt-stripe"
                x={0}
                width={W}
                y={r.y - r.h / 2}
                height={r.h}
              />
            ) : null
          )}
          {ticks.map((t) => (
            <g key={+t}>
              <line
                className="pt-grid"
                x1={x(t)}
                x2={x(t)}
                y1={s1 - 4}
                y2={H}
              />
              <text
                className={
                  t.getUTCMonth() === 0 && t.getUTCDate() === 1
                    ? 'pt-tick pt-tick-year'
                    : 'pt-tick'
                }
                x={x(t)}
                y={MARGIN.top}
                textAnchor="middle"
              >
                {tickLabel(t)}
              </text>
            </g>
          ))}
          {visibleMilestones.map((m) => (
            <g key={m.date + m.label} className="pt-milestone">
              <line
                x1={x(m.d)}
                x2={x(m.d)}
                y1={MARGIN.top + 16 + m.lane * MILESTONE_LANE}
                y2={H}
              />
              <text
                x={x(m.d) + 4}
                y={MARGIN.top + 24 + m.lane * MILESTONE_LANE}
              >
                {m.label}
              </text>
            </g>
          ))}
          {hoverWeek !== undefined && !drag && (
            <rect
              className="pt-column"
              x={weekX(hoverWeek) - 1}
              width={barWidth + 2}
              y={s1 - 4}
              height={H - s1 + 4}
            />
          )}
          {strip(s1, 'commits', 'Commits')}
          {strip(s2, 'added', 'Lines added')}

          {/* Empty space in the rows area still tracks the week. */}
          <rect
            x={MARGIN.left}
            y={rowsTop}
            width={W - MARGIN.left - MARGIN.right}
            height={H - rowsTop}
            fill="transparent"
            onPointerMove={onWeek}
          />

          {rows.some((r) => r.kind === 'band') && (
            <text
              className="pt-section"
              x={MARGIN.left - 10}
              y={bandsTop - 7}
              textAnchor="end"
            >
              Private projects
            </text>
          )}

          {rows.map((r, i) => {
            const sx = Math.max(x(r.f), MARGIN.left);
            const ex = Math.max(Math.min(x(r.l), W - MARGIN.right), sx + 1);
            const visibleWeeks = [...r.byWeek.values()].filter(
              (k) => k[0] >= weekFloor && k[0] <= lastWeek
            );
            const label =
              r.kind === 'band' ? data.categories[r.category] : r.name;
            const labelX = r.kind === 'band' ? MARGIN.left - 10 : sx - 7;
            return (
              <g
                key={`${r.kind}-${r.category}-${r.name ?? ''}-${i}`}
                className={`pt-row${hovered === r ? ' pt-hot' : ''}`}
                transform={`translate(0,${r.y})`}
                onPointerMove={(e) => onRow(e, i)}
              >
                <rect
                  x={0}
                  y={-r.h / 2}
                  width={W}
                  height={r.h}
                  fill="transparent"
                />
                {r.kind === 'band' ? (
                  <>
                    <rect
                      x={sx - 3}
                      width={ex - sx + 6}
                      y={-(r.h - 4) / 2}
                      height={r.h - 4}
                      rx={4}
                      fill={color(r.category)}
                      fillOpacity={0.09}
                    />
                    {visibleWeeks.map((k) => {
                      const h = Math.max(1.5, scales.band(k[1]));
                      return (
                        <rect
                          key={k[0]}
                          x={weekX(k[0])}
                          width={barWidth}
                          y={-h / 2}
                          height={h}
                          rx={Math.min(1, barWidth / 2)}
                          fill={color(r.category)}
                        />
                      );
                    })}
                  </>
                ) : (
                  <>
                    <line
                      x1={sx}
                      x2={ex}
                      stroke={color(r.category)}
                      strokeOpacity={0.45}
                      strokeWidth={1.2}
                    />
                    {visibleWeeks.map((k) => (
                      <g key={k[0]} transform={`translate(${weekX(k[0])},0)`}>
                        <circle
                          r={scales.halo(k[2])}
                          fill={color(r.category)}
                          fillOpacity={0.22}
                        />
                        <circle r={scales.bud(k[1])} fill={color(r.category)} />
                      </g>
                    ))}
                  </>
                )}
                {label &&
                  (r.href ? (
                    <a href={r.href}>
                      <text
                        className="pt-name"
                        x={labelX}
                        dy="0.32em"
                        textAnchor="end"
                      >
                        {label}
                      </text>
                    </a>
                  ) : (
                    <text
                      className={
                        r.kind === 'band' ? 'pt-name pt-band-name' : 'pt-name'
                      }
                      x={labelX}
                      dy="0.32em"
                      textAnchor="end"
                    >
                      {label}
                    </text>
                  ))}
                <text className="pt-totals" x={ex + 8} dy="0.32em">
                  {r.kind === 'band' && `${plural(r.count, 'project')} · `}
                  {num.format(r.commits)} · {lines(r.added)}
                </text>
              </g>
            );
          })}
          {drag && (
            <rect
              className="pt-brush"
              x={Math.min(drag.x0, drag.x1)}
              width={Math.abs(drag.x1 - drag.x0)}
              y={s1 - 4}
              height={H - s1 + 4}
            />
          )}
        </svg>
      </div>
      {hover && (
        <TipBox x={hover.x} y={hover.y}>
          {hovered ? (
            <RowTip
              row={hovered}
              week={hover.week}
              data={data}
              weekDate={weekDate}
            />
          ) : (
            <WeekTip
              week={hover.week}
              rows={rows}
              data={data}
              weekDate={weekDate}
            />
          )}
        </TipBox>
      )}
      <p className="pt-asof">As of {fmt(asOf)}</p>
    </div>
  );
}

// Places itself beside the pointer, flipping left or up to stay inside the viewport.
function TipBox({
  x,
  y,
  children,
}: {
  x: number;
  y: number;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width: w, height: h } = el.getBoundingClientRect();
    const gap = 14;
    const pad = 8;
    const left =
      x + gap + w > window.innerWidth - pad
        ? Math.max(pad, x - gap - w)
        : x + gap;
    const top =
      y + gap + h > window.innerHeight - pad
        ? Math.max(pad, y - gap - h)
        : y + gap;
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    el.style.visibility = 'visible';
  });
  return (
    <div ref={ref} className="pt-tip" style={{ visibility: 'hidden' }}>
      {children}
    </div>
  );
}

// Everything active in one week: named projects by name, private ones counted by category.
function WeekTip({
  week,
  rows,
  data,
  weekDate,
}: {
  week: number;
  rows: Row[];
  data: TimelineData;
  weekDate: (w: number) => Date;
}) {
  const active = rows
    .map((r) => ({ r, k: r.byWeek.get(week) }))
    .filter((a): a is { r: Row; k: Week } => !!a.k && a.k[1] > 0);
  const commits = active.reduce((a, { k }) => a + k[1], 0);
  const added = active.reduce((a, { k }) => a + k[2], 0);
  const named = active
    .filter(({ r }) => r.kind === 'project')
    .sort((a, b) => b.k[1] - a.k[1]);
  const bands = active.filter(({ r }) => r.kind === 'band');
  const shown = named.slice(0, MAX_TIP_ROWS);
  const more = named.length - shown.length;
  const touched =
    named.length + bands.reduce((a, { r }) => a + (r.active.get(week) ?? 0), 0);
  return (
    <>
      <b>Week of {fmt(weekDate(week))}</b>
      <br />
      {active.length ? (
        <>
          <b>{plural(touched, 'project')}</b> · {plural(commits, 'commit')} · +
          {num.format(added)} lines
        </>
      ) : (
        <span className="pt-muted-text">No commits that week</span>
      )}
      {active.length > 0 && (
        <table>
          <tbody>
            {shown.map(({ r, k }) => (
              <tr key={`n-${r.name}`}>
                <td>
                  <i style={{ background: color(r.category) }} /> {r.name}
                </td>
                <td className="pt-n">{num.format(k[1])}</td>
                <td className="pt-n">+{lines(k[2])}</td>
              </tr>
            ))}
            {more > 0 && (
              <tr>
                <td className="pt-muted-text" colSpan={3}>
                  and {more} more
                </td>
              </tr>
            )}
            {bands.map(({ r, k }) => (
              <tr key={`b-${r.category}`}>
                <td>
                  <i style={{ background: color(r.category) }} />{' '}
                  {r.active.get(week)} private · {data.categories[r.category]}
                </td>
                <td className="pt-n">{num.format(k[1])}</td>
                <td className="pt-n">+{lines(k[2])}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

function RowTip({
  row,
  week,
  data,
  weekDate,
}: {
  row: Row;
  week: number;
  data: TimelineData;
  weekDate: (w: number) => Date;
}) {
  const k = row.byWeek.get(week);
  const band = row.kind === 'band';
  return (
    <>
      <b>{band ? `${plural(row.count, 'private project')}` : row.name}</b>{' '}
      <span className="pt-muted-text">· {data.categories[row.category]}</span>
      <br />
      {fmt(row.f)} → {fmt(row.l)}
      <table>
        <tbody>
          <tr>
            <td>Commits</td>
            <td className="pt-n">{num.format(row.commits)}</td>
          </tr>
          <tr>
            <td>Lines added</td>
            <td className="pt-n">+{num.format(row.added)}</td>
          </tr>
          <tr>
            <td>Lines removed</td>
            <td className="pt-n">−{num.format(row.deleted)}</td>
          </tr>
        </tbody>
      </table>
      <b>Week of {fmt(weekDate(week))}</b>:{' '}
      {k ? (
        <>
          {band && `${plural(row.active.get(week) ?? 0, 'project')}, `}
          {plural(k[1], 'commit')}, +{num.format(k[2])} / −{num.format(k[3])}
        </>
      ) : (
        <span className="pt-muted-text">no commits</span>
      )}
    </>
  );
}
