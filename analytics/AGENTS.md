# Analytics

A Cloudflare Worker (`analytics`) and D1 database that count visits to danielcorin.com, built to replace GoatCounter. It deploys separately from the blog, which stays assets-only.

## How it works

- The inline script in `src/layouts/Layout.astro` posts each visit to `https://www.danielcorin.com/_/page`, a route that belongs to this Worker. It is not on `analytics.danielcorin.com` because EasyPrivacy blocks collectors there. Before changing the path, test it against the current lists with `@ghostery/adblocker`.
- `src/collect.ts` checks the visit and stores it once per person, page, and UTC day. `src/seen.ts` does that with a hash whose daily salt lives only in KV.
- `analytics.danielcorin.com/api/*` takes `Authorization: Bearer <API_TOKEN>`; `analytics.danielcorin.com/` is the private page, behind the Access app "Analytics (danielcorin.com)", whose audience tag is `ACCESS_AUD`. The token is the Worker secret `API_TOKEN`; on Dan's Mac it is in Keychain, service `llc.wvlen.project.thought-eddies.production`, account `ANALYTICS_API_TOKEN`.
- Times are stored in UTC and reported by day in New York.

## Commands

Run these in `analytics/`, which has its own lockfile.

- `pnpm dev` - migrate the local database and serve at `localhost:8787`, signed in, with the API token `local`. Point the CLI at it with `ANALYTICS_URL=http://localhost:8787 ANALYTICS_API_TOKEN=local`.
- `pnpm test`, `pnpm check` - tests against local D1 and KV, and types.
- `pnpm run deploy` - migrate production and deploy. (`pnpm deploy` is a different, built-in command.)
- Pushing `analytics/**` to `main` runs the tests and deploys the code, but GitHub's token can't change D1. Run `pnpm migrate` before pushing code that needs a new migration.
- `pnpm exec wrangler -c wrangler.jsonc <command>` - anything else. Without `-c`, Wrangler stops with "Found both a user configuration file" once the blog has been built.
- `python3 ../scripts/import_goatcounter.py` - load GoatCounter's history (`--export` makes a new export, at most one an hour; `--remote` loads production). Exports stay in `~/.cache/thought-eddies/goatcounter`: they name the account's email and this repo is public.

## Reading the data

`cli/analytics` is a command for agents, installed with `cli/install` into `~/.local/bin`. `analytics --help` explains it. It and the page use the same API and filters (`src/query.ts`):

- `days` (a number or `all`; 30 by default), or `from` and `to`. Days are New York days, both included.
- `path` for one page, `ref` for one referrer (empty for visits whose browser sent none), `site`.
- `source`: `visits`, `goatcounter`, or `auto`, which picks the one covering more of the range. The response names the one it used.

Every response repeats its filters and gives the days each source covers. Counts come as `visits` and `flagged`, the visits that look automated.

- `/api/summary` - totals, and `previous`: the same number of days before, or null when they weren't all counted.
- `/api/trend` - both sources side by side: each day, or past 45 days the median day of each week.
- `/api/pages`, `/api/referrers`, `/api/countries`, `/api/missing` - ranked lists, cut to `limit` (100), with the full `total`. GoatCounter has no countries.
- `/api/visits` - every path's visits for each day.

## Rules

- Never store or log an IP address or user agent. `invocation_logs` is off because those logs keep the whole request. Log errors, never requests.
- Keep the salt out of D1, whose Time Travel can restore deleted rows.
- Protect the page with an Access application for the **hostname** `analytics.danielcorin.com`, with `/api/*` as a public path. Never turn on Access from the Worker's own Access tab: it covers every route, so readers' visits would be refused.
- `bot` marks a visit and never drops it, so a bad rule in `src/bots.ts` can be corrected in place.
- Never draw GoatCounter's numbers and this counter's as one line.
