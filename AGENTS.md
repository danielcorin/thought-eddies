# CLAUDE.md

## What

Astro-based digital garden/blog. File-based content, no database.

## Project Structure

```
src/content/     # Content collections (posts, logs, til, projects, garden, etc.)
src/pages/       # File-based routing with dynamic routes
src/components/  # Astro components (.astro) + React for interactivity (.tsx)
src/layouts/     # Page layouts
src/styles/      # Global CSS
scripts/         # Utility scripts (new_post.py, new_til.py, new_log.py)
```

## Commands

```bash
pnpm dev          # Dev server at localhost:4321
pnpm build        # Production build
pnpm deploy       # Build + deploy to Cloudflare Workers
pnpm format       # Format with Prettier
```

Local environment variables are loaded from `.env` by mise (configured in
`mise.toml`). Do not add a direnv `.envrc`.

## Deployment

The site is a Cloudflare **Worker** (`thought-eddies`), deployed by
`.github/workflows/deploy-site.yml` on push to `main`. Every route is
prerendered, feeds included (the link blog's feed is `/links/rss.xml`, built
from `src/content/links`), so `@astrojs/cloudflare` v14 emits an assets-only
Worker: `dist/client` plus a generated `dist/client/wrangler.json` that the root
`wrangler.jsonc` feeds into (`dist/server` stays empty) — so `wrangler deploy`
must run _after_ `pnpm build`. Adding a route with `prerender = false` brings
back a server Worker in `dist/server`. Unknown paths get `404.html` through
`assets.not_found_handling`.

Note: this used to be a Cloudflare **Pages** project. Pages expected a flat
`dist/`, so don't point a build at `dist` and expect it to serve — that
mismatch once buried the whole site under `/client/*`.

## Content Creation

Use mise tasks for new content (`just` is a project-local alias for `mise`):

- `mise run post "Title"` - new blog post
- `mise run til category "Title"` - new TIL entry
- `mise run log` - new daily log
- `mise run sync-logs` - pull entries from the Logs journal, then commit and push `src/content/logs` (`--dry-run` to preview without committing)
- `mise run links` - write link posts (`src/content/links`) from the Links app's publishing collection (Way Enough) via `links list --publishing true`, then commit and push `src/content/links` (`-- --dry-run` to preview without committing). The Jobs job `thought-eddies-links` runs it daily. Identity is the Links `itemId`; slugs never change, removal from the collection never deletes a post, the item's note becomes the body, and `updatedAt` moves only when the rendered post changes. Raindrop is frozen and no longer read.
- `mise run link-webmentions` - dry run: discover which link targets accept Webmentions (`-- --send` posts them). `mise run send-link-webmentions` sends with `--allow-failed-targets`, then commits and pushes `scripts/link_webmentions_state.json`; the Jobs job `thought-eddies-webmentions` runs it daily at 4:00 AM, after the 3:30 link sync has deployed. A source page that isn't live yet is recorded as `waiting-source` and retried next run; a target that fails 3 times (`attempts` in the ledger) is skipped until `--retry`.
- `mise run goatcounter-404s` - report URLs readers hit as 404s in GoatCounter (the 404 page records the missing path with the title `404: Not Found`), rechecked live, with likely alias targets, the content file to edit, internal links to the missing URL, and referrers (`-- --days N`, `--check-all`, `--json`). The `goatcounter-404s` skill (`.agents/skills`, linked from `.claude/skills`) decides which ones get an alias. Aliases only render for posts, til, projects, and feeds (`src/pages/[...alias].astro`). URL patterns (unpadded log days, old pagination) are 301s in `public/_redirects`, which Cloudflare applies before assets; `npx wrangler dev` after a build serves them locally. The API is read from the custom domain `https://stats.danielcorin.com`. The API key is shared with `site-stats` in `~/dev/tools`: Keychain service `llc.wvlen.project.site-stats.production`, account `GOATCOUNTER_API_KEY_DANIELCORIN`.
- `mise run project-timeline` - rebuild `src/data/project-timeline.json` (the timeline on `/projects`) from git history, then commit and push that file (`-- --dry-run` prints the summary and every name that would be public). Sources: the repos one or two folders under `~/dev`, plus every non-fork repo of the `github_owners` in `scripts/project_timeline.toml` (bare copies cached in `~/.cache/thought-eddies/project-timeline`, fetched each run). It must run on Dan's Mac: CI can't see `~/dev` or the private repos.

### Project timeline privacy

This repository is public, so `scripts/sync_project_timeline.py` writes only public-safe data. A project is named only when its GitHub repo is public (or it is a private `<name>-src` repo whose `<name>` twin is public), linking to GitHub, or when a write-up in `src/content/projects/<slug>` matches its folder or repo name, taking the write-up's title and linking to `/projects/<slug>` (the write-up wins over GitHub). Every other project is just an opaque id, a category, dates, and counts; no paths, remotes, or private names. The script refuses to write if any other text would land in the file. Keep it that way:

- `scripts/project_timeline.toml` is committed, so it may name directories and public repos only. Private repos are categorized (by `~/dev` path or `owner/name`) or excluded in `~/.config/thought-eddies/project-timeline.toml`, which never enters the repo. Exclude automated-data repos and history-rewritten copies of a project there, or they double-count.
- The data accumulates: each project's `id` is a hash of its own root commit, and a project a run no longer finds (folder deleted, repo removed) keeps its last published row. Its name and links are rechecked each run, so a repo that goes private or a write-up that's deleted takes the name with it.
- Commits count when the author name is in `authors` or the email is the global git `user.email` (read at run time). Repos where most commits are someone else's are clones and drop out; copies that share a root commit (a mirror and its `-src` repo) are one project. Roots shared by three or more repos (apps split out of `macapps-monorepo`) are ancestry and don't merge projects.
- Lines added skip lockfiles, data (`json`, `csv`, `txt`, ...), `Generated/`, vendored and build folders, and license/notice files.

Content schemas are defined in `src/content/config.ts`. Key fields:

- Posts: `draft: true` by default, set `draft: false` to publish
- All content uses frontmatter validated by Zod schemas

### Bluesky Comments

To show comments on a post, add the `bsky` frontmatter field with the post ID from the Bluesky URL. For `https://bsky.app/profile/danielcorin.com/post/3lnbcug67ys2d`:

```yaml
bsky: '3lnbcug67ys2d'
```

Full AT URIs (`at://did:plc:.../app.bsky.feed.post/...`) are also supported.

### LinkedIn Posts

LinkedIn has no public oEmbed, so `<LinkedInPost>` keeps a copy of the post
text in the log and links back to LinkedIn for comments. The date comes from
the activity id in the URL.

```mdx
import LinkedInPost from '@components/LinkedInPost.astro';

<LinkedInPost id="https://www.linkedin.com/feed/update/urn:li:activity:7513325307572011008/">

Post text as Markdown.

</LinkedInPost>
```

### Reprise Writing Replays

A post can replay the Reprise recording of its own writing. Export the open
document into the post folder, then embed it:

```sh
reprise export --force --no-keys --compact --output src/content/posts/<year>/<slug>/writing.reprise.json
```

```mdx
import RepriseReplay from '@components/RepriseReplay.astro';
import recording from './writing.reprise.json';
import recordingUrl from './writing.reprise.json?url';

<RepriseReplay recording={recording} src={recordingUrl} />
```

The post body is the recording's final text, rendered through the normal
Markdown pipeline at build time. Readers get the rendered post by default and
a "Watch me write it" button that loads the recording on demand. The build
fails if the export does not replay to its final text. `--no-keys` drops
keystroke events the player never uses and `--compact` writes Reprise's
`reprise-compact` encoding (positional arrays, delta times); together they
cut the file to about 8% of a full export. The reducer in
`src/utils/reprise.ts` accepts either encoding and expands compact files to
the v1 object form, so the player only ever sees one shape.

When Sequoia publishes to atproto, `scripts/sequoia-content.mjs` swaps the
MDX body for the recording's final text, so the record's `textContent` holds
the post itself and not the player code. Sequoia has no hook for this, so
`patches/sequoia-cli@*.patch` adds a `contentTransform` option to
`sequoia.json`. If you upgrade `sequoia-cli`, redo the patch.

## Key Files

- `src/content/config.ts` - Content collection schemas
- `astro.config.mjs` - Build config, integrations, plugins
- `tsconfig.json` - Path aliases: `@components`, `@layouts`, `@styles`, `@utils`

## SEO

`src/layouts/Layout.astro` owns page metadata: pass `description`,
`article` (dates, tags) and `markdownUrl` from entry layouts, and `noindex`
for thin listing pages (tags, pagination). Two post-build integrations in
`plugins/` finish the job: `trailing-slash-links.mjs` rewrites internal links
to `/path/` (Workers assets 307-redirect `/path`), and `sitemap-cleanup.mjs`
drops noindex pages from the sitemap and adds `<lastmod>` from each page's
article time. Both read the built HTML, so new templates are covered
automatically.

## Notes

- Package manager: pnpm (not npm/yarn)
- Environment manager: mise (not direnv)
- Quote paths with special characters in bash
- Prefer Astro components; use React only when interactivity requires it

## Agent gotchas

- **DNS and redirects:** `danielcorin.com` and `www` are proxied `AAAA 100::` records; www is served by the Worker route in `wrangler.jsonc`. Cloudflare redirect rules handle HTTP→HTTPS and apex→www. Never point records back at `thought-eddies.pages.dev`: detaching a Pages custom domain silently stops Cloudflare serving a proxied CNAME to it, which took www down once. Wrangler's OAuth token can't read zone rules or DNS, and Dan makes domain changes himself.
- **Footer shader** (`src/components/EddyCurrents.astro`, notes in `design/eddy-currents.md`): no pointer interaction; Dan had it removed. Don't add it back unless asked.
- `astro dev` daemonizes: manage it with `npx astro dev stop|status|logs`. Stale servers pile up on 4321+ and can serve an old bundle; kill listeners on 4321–4328 before verifying.
- A dev-only "Invalid hook call" comes from mixed Vite optimizer generations: stop the server, `rm -rf node_modules/.vite*`, restart, reload tabs.
- Running `prettier` directly ignores the plugins and mangles MDX JSX comments. Put author notes in frontmatter `#` comments; pass `--plugin prettier-plugin-astro` for `.astro` files.
- **Browser checks:** borrow `playwright-core` from a sibling project with the shared `~/Library/Caches/ms-playwright` browsers. Headless Chromium needs `--use-angle=metal --enable-gpu` for real WebGL. Use `waitUntil: 'load'`; `networkidle` never resolves under `astro dev`. Safari never reports `navigator.deviceMemory`, so a missing value isn't low memory.
- **Dependency updates:** `pnpm update '!sequoia-cli'` (a plain update moves it past 0.5.7 and fails with `ERR_PNPM_UNUSED_PATCH`). Dependabot alerts on sequoia-cli's declared deps only touch unused copies (it ships one bundle), so overrides clear them. Use `^x.y.z` floors in `pnpm.overrides`, not exact pins. An override on a direct dependency must match the version `pnpm update` writes, or CI's frozen install rejects the lockfile; check with `CI=true pnpm install --frozen-lockfile` before pushing. Stay on TypeScript 6 until `@astrojs/check` supports 7 (`astro check` runs in pre-commit).
