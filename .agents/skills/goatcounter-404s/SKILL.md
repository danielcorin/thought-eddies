---
name: goatcounter-404s
description: Pull GoatCounter stats for danielcorin.com, find URLs readers hit as 404s, and decide which deserve an alias (a redirect from the old URL to the page it meant) so they stop breaking. Use when Dan asks to check 404s, broken or dead URLs, GoatCounter errors, missing pages, or whether to add aliases or redirects for thought-eddies.
---

# Fix 404s from GoatCounter with aliases

The 404 page reports the missing path to GoatCounter with the title `404: Not Found`, so GoatCounter holds a record of every URL a real browser (it counts from JavaScript, so mostly not bots) failed to load. This skill turns that record into aliases, fixes to broken links, or a decision to leave a 404 alone.

## 1. Get the report

```sh
mise run goatcounter-404s                 # last 30 days
mise run goatcounter-404s -- --days 90    # wider window
mise run goatcounter-404s -- --json       # structured output
```

`scripts/goatcounter_404s.py` pages through every path with hits, keeps those titled `404: Not Found`, rechecks each against the live site (anything that now loads is dropped: already fixed), and for each one that still fails prints:

- `->` candidate targets from the live sitemap: `same page once ... cleaned up` (case, `%` encoding, trailing punctuation, `.html`), `same slug` (the last path segment matches a live page), or `similar slug (0.xx)` (a likely typo), each with the content file that would get the alias;
- `already an alias in <file>`: the fix is committed but not deployed yet;
- `linked from <file>`: a page on this site links to the missing URL;
- `referrers`: where readers came from (GoatCounter's top five).

`--check-all` rechecks every path with hits, not just those titled 404. Use it now and then to catch pages that loaded once and broke later, such as a renamed post whose old title GoatCounter kept.

If it says the key is missing or rejected (`unknown token`), Dan has to make a new API key at https://stats.danielcorin.com/user/api (the site's custom domain; GoatCounter answers every API call with `not found` when the key comes from a different site) with permission to read statistics, and store it himself in his own terminal. Never ask him to paste it into the chat:

```sh
/usr/bin/security add-generic-password -U -s 'llc.wvlen.project.site-stats.production' -a 'GOATCOUNTER_API_KEY_DANIELCORIN' -w
```

The key is shared with the `site-stats` tool in `~/dev/tools`.

## 2. Decide each 404

Work through the list in order of visitors. For each path choose one:

| Situation                                                                                                                                      | Action                                                                                   |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `linked from` a file on this site                                                                                                              | Fix the link in that file. Add an alias too only if referrers show outside traffic.      |
| One clear target: `cleaned up`, or a single `same slug` match in the same section, or an old URL shape (no year, an old section name, `.html`) | Add an alias.                                                                            |
| Several `same slug` matches, or only `similar slug`                                                                                            | Open the candidates and pick one only when the path clearly means it. Otherwise ask Dan. |
| No target, a page Dan deleted on purpose, a guess (`/blog`, `/feed`, `/rss`) that isn't worth a page                                           | Leave it. Mention it in the summary.                                                     |
| Scanner probes (`.php`, `wp-`, `.env`), or one visitor with no referrer and no plausible target                                                | Ignore it.                                                                               |

An alias is worth adding when the old URL is out in the world: a referrer outside the site, an older URL scheme, or a link Dan shared. One stray visit to a mistyped URL isn't worth one.

**Look for patterns before adding many aliases.** The report lists repeated shapes at the top. When several 404s share one shape (an unpadded log day, an old pagination page, `/posts/<slug>` without the year), fix the shape with one rule in `public/_redirects` instead of adding the same alias to many files. Cloudflare applies that file before serving assets, as real 301s, and it also covers pages aliases can't (logs, tags, listings). Add a new rule only with Dan's go-ahead, since it changes how the live site answers a whole family of URLs.

`_redirects` rules: `source destination 301`, one per line, top-most match wins. A `:name` placeholder matches one path segment and a single `*` splat matches the rest (`:splat` in the destination). Trailing slashes aren't matched loosely, so write both `/x` and `/x/` forms of a placeholder rule (a splat covers both). Limits: 2,000 static and 100 dynamic rules. Test new rules before pushing: `pnpm build`, then `npx wrangler dev --port 8799 --local` and `curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' http://localhost:8799<path>` for each old path and for a real page the rule must not catch; stop the server afterwards.

## 3. Add the alias

Add the missing path, without the leading slash, to the `aliases` list in the frontmatter of the target's content file:

```yaml
aliases:
  - posts/clean-python-setup
```

- `src/pages/[...alias].astro` only renders aliases for **posts, til, projects, and feeds**. Breadcrumbs, garden, and the rest accept `aliases` in their schema but nothing renders them; the report says so as a note. Wire that collection into the route first, or tell Dan.
- An alias must not match a page that exists: the real route wins and the alias silently does nothing. The report only suggests targets for paths that 404, so this only comes up with hand-picked aliases. Likewise a `_redirects` rule wins over a real page, so make sure no live page matches its source.
- Drop the trailing slash. A path ending in `.html` works as an alias (`code/2013/07/23/qc.html` is one), but check it after the build.
- Change no other frontmatter. Before editing, run `git status --short -- <file>`; if the file has changes you didn't make, leave it and tell Dan.

## 4. Verify and hand off

1. `pnpm build`, then confirm each alias produced `dist/client/<alias>/index.html` containing a `Redirecting to:` line with the right target.
2. Commit only the files you changed, by name: `git commit -m "Add aliases for 404s" -- <files>`.
3. Pushing to `main` deploys the site. Push only when Dan asked for it in this request; otherwise say the commit is ready to push. After a deploy, `curl -sS -o /dev/null -w '%{http_code}\n' https://www.danielcorin.com/<alias>/` should print 200 (the alias page, which redirects with a meta refresh).

Close with a short summary: the aliases and `_redirects` rules you added (old path → target), links you fixed, 404s you left and why, and any pattern worth a route-level rule.
