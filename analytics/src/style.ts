// Colors are the blog's own (src/styles/theme.css).
export const STYLE = `
:root {
  color-scheme: light dark;
  --bg: light-dark(#f4f1e4, #1c1b17);
  --ink: light-dark(#2d3436, #cccccc);
  --quiet: light-dark(#596368, #a8a8a8);
  --line: light-dark(#dcd8c8, #35332d);
  --accent: light-dark(#0971c4, #4dabf7);
  --past: light-dark(#7d868a, #8a8a8a);
  --bar: light-dark(#e3dfcf, #2e2c27);
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--ink); font: 16px/1.5 system-ui, sans-serif; }
main { max-width: 44rem; margin: 0 auto; padding: 1.5rem 1rem 4rem; }
h1 { font-size: 1.25rem; margin: 0 0 1rem; }
h2 { font-size: 1rem; margin: 2.5rem 0 .25rem; }
p { margin: 0; }
a { color: inherit; text-decoration-color: var(--quiet); text-underline-offset: .2em; }
a:hover { color: var(--accent); }
.quiet, small { color: var(--quiet); }
small { display: block; font-size: .8125rem; }

nav { display: flex; flex-wrap: wrap; gap: .75rem 1.5rem; align-items: center; margin-bottom: 1.5rem; font-size: .875rem; }
.choices { display: flex; gap: .25rem; margin-left: -.5rem; }
.choices a { padding: .375rem .5rem; border-radius: 6px; color: var(--quiet); text-decoration: none; white-space: nowrap; }
.choices a:hover { color: var(--ink); }
.choices a[aria-current] { background: var(--bar); color: var(--ink); }
form { display: flex; gap: .5rem; align-items: center; color: var(--quiet); }
form input, form button { font: inherit; color: var(--ink); background: none; border: 1px solid var(--line); border-radius: 6px; padding: .3125rem .5rem; min-width: 0; }
form button { cursor: pointer; }
form button:hover { background: var(--bar); }
.narrowed { display: flex; flex-direction: column; gap: .25rem; margin-bottom: 1rem; }
.narrowed a + a, .narrowed span:not(:has(a + a)) a { margin-left: .5rem; font-size: .875rem; color: var(--quiet); }
.total b { font-size: 2rem; line-height: 1.2; }

table { width: 100%; border-collapse: collapse; }
th, td { padding: .4rem 0; border-bottom: 1px solid var(--line); text-align: left; vertical-align: top; overflow-wrap: anywhere; }
th { font-size: .8125rem; font-weight: 400; color: var(--quiet); overflow-wrap: normal; }
th:not(:first-child), td:not(:first-child) { width: 4.5rem; text-align: right; font-variant-numeric: tabular-nums; }

.bar { position: relative; isolation: isolate; padding-left: .5rem; padding-right: .5rem; }
.bar::before { content: ''; position: absolute; z-index: -1; inset: 3px auto 3px 0; width: var(--share); background: var(--bar); border-radius: 0 4px 4px 0; }
.bar a { text-decoration: none; }
.bar a:hover { text-decoration: underline; }

figure { margin: 0; }
.readout { display: flex; flex-wrap: wrap; gap: 0 1rem; font-size: .875rem; color: var(--quiet); font-variant-numeric: tabular-nums; }
.readout b { display: inline-block; min-width: 2.5em; color: var(--ink); }
.readout [data-label] { min-width: 9.5rem; }
.readout i { display: inline-block; width: 14px; height: 2px; margin-right: .4rem; vertical-align: middle; background: var(--past); }
.readout i.visits { background: var(--accent); }
.plot { position: relative; height: 200px; margin-top: 1rem; touch-action: pan-y; }
.grid { position: absolute; left: 2rem; right: 0; border-top: 1px solid var(--line); }
.grid span { position: absolute; right: 100%; margin-right: .5rem; transform: translateY(-50%); font-size: .75rem; color: var(--quiet); font-variant-numeric: tabular-nums; }
.area { position: absolute; inset: 0 4px 0 2rem; }
.area svg { display: block; width: 100%; height: 100%; overflow: visible; }
.area path { fill: none; stroke: var(--past); stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; vector-effect: non-scaling-stroke; }
.area path.visits { stroke: var(--accent); }
.area path.dot { stroke-width: 7; }
.switch { position: absolute; top: 0; bottom: 0; border-left: 1.5px dashed var(--quiet); }
.cursor { position: absolute; top: 0; bottom: 0; border-left: 1px solid var(--quiet); pointer-events: none; }
.axis { position: relative; height: 1.25rem; margin: .375rem 4px 0 2rem; font-size: .75rem; color: var(--quiet); }
.axis span { position: absolute; white-space: nowrap; }
details { margin-top: .75rem; }
summary { font-size: .875rem; color: var(--quiet); cursor: pointer; }
details th:not(:first-child), details td:not(:first-child) { width: 7rem; }
`;
