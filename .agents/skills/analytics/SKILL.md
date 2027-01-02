---
name: analytics
description: Read danielcorin.com's traffic with the `analytics` CLI: visits over time, top pages, referrers, countries, missing pages, one page's or referrer's history, and GoatCounter's numbers back to March 2024. Use when Dan asks how the site or a post is doing, what is popular, where readers come from, whether traffic rose or fell, or to compare the two counters. To decide on aliases for broken URLs, use goatcounter-404s.
---

# Read the site's traffic

`analytics` (installed at `~/.local/bin/analytics`, source `analytics/cli`) reads the analytics Worker's API. It gets its token from Keychain itself; never look up, print, or pass the token. It only reads, so it can't change anything.

```sh
analytics summary                          # totals for the last 30 days
analytics trend --days 90                  # visits over time, both counters
analytics pages --days 7 --limit 10
analytics pages --ref news.ycombinator.com # what one site sent people to
analytics trend --path /til/uv/env-vars/   # one page; a full URL works too
analytics referrers --from 2026-11-01 --to 2026-11-30
analytics missing --days 90 --json         # --json gives the full response
```

Every command takes the same filters; `analytics --help` explains them.

## Reading the numbers

- There are two counters: this site's own (`visits`), which began 2027-01-02, and GoatCounter's imported history (`goatcounter`). Without `--source` the CLI uses the one covering more of the range and names it in the first line. Say which one a number came from. They count differently, so never add them or join them into one series.
- GoatCounter's numbers stop at the last import, which the first line gives when it matters.
- `flagged` visits look automated and aren't in `visits`.
- GoatCounter's totals include days when a crawler walked the site, such as 929 visits on 2026-05-18. Judge a change by `trend`, whose weeks use the median day, rather than by totals.
- The site gets about a dozen visits a day, so a day or a page moving by a few visits means little.
