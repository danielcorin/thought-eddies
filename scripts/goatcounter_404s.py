#!/usr/bin/env python3

"""Find pages readers hit as 404s in GoatCounter and suggest alias targets.

The 404 page tells GoatCounter the missing path (``src/layouts/Layout.astro``)
and its title is ``404: Not Found``, so a path whose recorded title contains
that is a 404 a real browser saw. Each one is rechecked against the live site
(it may have been fixed since), then matched against the live sitemap to find
the page it probably meant, the content file whose ``aliases`` would fix it,
any links to it inside ``src/content``, and its top referrers.

The script only reports; deciding whether an alias is worth adding is the
``goatcounter-404s`` skill's job.

The GoatCounter API key is shared with the ``site-stats`` tool: login Keychain,
service ``llc.wvlen.project.site-stats.production`` (``GOATCOUNTER_SECRETS_SERVICE``
overrides it), account ``GOATCOUNTER_API_KEY_DANIELCORIN``. The API is read from
the site's custom domain, https://stats.danielcorin.com (``GOATCOUNTER_URL``
overrides it).

Examples:
    mise run goatcounter-404s
    mise run goatcounter-404s -- --days 90
    mise run goatcounter-404s -- --json
"""

from __future__ import annotations

import argparse
import difflib
import json
import os
import re
import subprocess
import sys
import time
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict, dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Callable
from urllib.error import HTTPError, URLError
from urllib.parse import unquote, urlencode, urlsplit
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
CONTENT = ROOT / "src" / "content"
SITE = "danielcorin"
# The GoatCounter site lives on a custom domain; its API key only works there.
STATS_URL = os.environ.get("GOATCOUNTER_URL", "https://stats.danielcorin.com").rstrip("/")
BASE_URL = "https://www.danielcorin.com"
KEYCHAIN_SERVICE = "llc.wvlen.project.site-stats.production"
NOT_FOUND_TITLE = "404: Not Found"
USER_AGENT = "thought-eddies-404-check/1.0"

# Collections that src/pages/[...alias].astro turns into redirects, keyed by
# the first URL segment. Other collections accept `aliases` in their schema
# but nothing renders them.
ALIAS_COLLECTIONS = {"posts": "posts", "til": "til", "projects": "projects", "feeds": "feeds"}

# Paths only scanners ask for. GoatCounter counts from JavaScript, so these are
# rare, but they are never worth an alias.
PROBE = re.compile(
    r"(\.php|\.asp|\.env|wp-|xmlrpc|/\.git|/cgi-bin|/admin|\.sql|\.bak)(/|$)", re.I
)
TRAILING_JUNK = ".,;:!?)]}>'\"*"


@dataclass
class Suggestion:
    url: str
    reason: str
    source: str | None = None  # content file to add the alias to
    note: str | None = None


@dataclass
class NotFound:
    path: str
    count: int
    live_status: int | None
    probe: bool = False
    suggestions: list[Suggestion] = field(default_factory=list)
    alias_pending: str | None = None  # file that already lists this alias
    linked_from: list[str] = field(default_factory=list)
    referrers: list[tuple[str, int]] = field(default_factory=list)


# --- GoatCounter ------------------------------------------------------------


def api_key() -> str:
    key = os.environ.get("GOATCOUNTER_API_KEY")
    if key:
        return key
    service = os.environ.get("GOATCOUNTER_SECRETS_SERVICE", KEYCHAIN_SERVICE)
    if not service:
        sys.exit("GOATCOUNTER_SECRETS_SERVICE must not be empty")
    account = f"GOATCOUNTER_API_KEY_{SITE.upper()}"
    result = subprocess.run(
        ["/usr/bin/security", "find-generic-password", "-s", service, "-a", account, "-w"],
        capture_output=True,
        text=True,
    )
    key = result.stdout.strip()
    if result.returncode != 0 or not key:
        sys.exit(
            f"No Keychain item {service}/{account}. Create an API key at "
            f"{STATS_URL}/user/api (read statistics), then store it with:\n"
            f"  /usr/bin/security add-generic-password -U -s '{service}' -a '{account}' -w"
        )
    return key


def gc_get(key: str, path: str, params: dict) -> dict:
    url = f"{STATS_URL}/api/v0{path}?{urlencode(params)}"
    for attempt in range(5):
        request = Request(
            url,
            headers={
                "Authorization": f"Bearer {key}",
                "Content-Type": "application/json",
                "User-Agent": USER_AGENT,
            },
        )
        try:
            with urlopen(request, timeout=30) as response:
                return json.load(response)
        except HTTPError as error:
            if error.code == 429 and attempt < 4:
                time.sleep(float(error.headers.get("Retry-After") or 2))
                continue
            body = error.read().decode(errors="replace")[:300]
            if "unknown token" in body:
                sys.exit(
                    "GoatCounter rejected the API key (unknown token). Create a new one at "
                    f"{STATS_URL}/user/api and store it with:\n"
                    f"  /usr/bin/security add-generic-password -U -s '{KEYCHAIN_SERVICE}' "
                    f"-a 'GOATCOUNTER_API_KEY_{SITE.upper()}' -w"
                )
            sys.exit(f"GoatCounter {path} failed: HTTP {error.code}: {body}")
    raise AssertionError("unreachable")


def fetch_hits(key: str, start: datetime, end: datetime) -> list[dict]:
    """Every path with hits in the window, paging with exclude_paths."""
    hits: list[dict] = []
    seen: set[int] = set()
    while True:
        params = {
            "start": start.strftime("%Y-%m-%dT%H:00:00Z"),
            "end": end.strftime("%Y-%m-%dT%H:00:00Z"),
            "limit": 100,
        }
        if seen:
            params["exclude_paths"] = ",".join(str(i) for i in sorted(seen))
        page = gc_get(key, "/stats/hits", params)
        fresh = [h for h in page.get("hits", []) if h["path_id"] not in seen]
        hits.extend(fresh)
        seen.update(h["path_id"] for h in fresh)
        if not page.get("more") or not fresh:
            return hits
        time.sleep(0.3)


def fetch_referrers(key: str, path_id: int, start: datetime, end: datetime) -> list[tuple[str, int]]:
    page = gc_get(
        key,
        f"/stats/hits/{path_id}",
        {
            "start": start.strftime("%Y-%m-%dT%H:00:00Z"),
            "end": end.strftime("%Y-%m-%dT%H:00:00Z"),
            "limit": 5,
        },
    )
    return [(r.get("name") or "(direct)", r.get("count", 0)) for r in page.get("refs", [])]


# --- Live site --------------------------------------------------------------


def live_status(path: str) -> int | None:
    request = Request(BASE_URL + path, method="GET", headers={"User-Agent": USER_AGENT})
    try:
        with urlopen(request, timeout=20) as response:
            return response.status
    except HTTPError as error:
        return error.code
    except URLError:
        return None


def sitemap_paths() -> list[str]:
    def get(url: str) -> ET.Element:
        with urlopen(Request(url, headers={"User-Agent": USER_AGENT}), timeout=30) as r:
            return ET.fromstring(r.read())

    ns = "{http://www.sitemaps.org/schemas/sitemap/0.9}"
    paths: list[str] = []
    for sitemap in get(f"{BASE_URL}/sitemap-index.xml").iter(f"{ns}loc"):
        for loc in get(sitemap.text.strip()).iter(f"{ns}loc"):
            paths.append(urlsplit(loc.text.strip()).path)
    return paths


# --- Matching ---------------------------------------------------------------


def normalize(path: str) -> str:
    path = unquote(urlsplit(path).path).strip()
    path = path.rstrip(TRAILING_JUNK)
    path = re.sub(r"/index\.html?$", "/", path)
    path = re.sub(r"\.html?$", "", path)
    parts = [s.strip() for s in path.split("/") if s.strip()]
    return "/" + "/".join(parts).lower() + "/" if parts else "/"


def segments(path: str) -> list[str]:
    return [s for s in path.strip("/").split("/") if s]


def slug_variants(slug: str) -> set[str]:
    """A slug and its forms with a leading date or trailing extension removed."""
    out = {slug}
    out.add(re.sub(r"^\d{4}-\d{2}-\d{2}-", "", slug))
    out.add(re.sub(r"\.(md|mdx)$", "", slug))
    return out


def suggest(
    path: str,
    live: list[str],
    live_set: set[str],
    exists: Callable[[str], bool] | None = None,
) -> list[Suggestion]:
    """Likely targets for a missing path.

    ``exists`` confirms pages the sitemap leaves out (noindex pages such as
    tags); it defaults to sitemap membership.
    """
    exists = exists or live_set.__contains__
    norm = normalize(path)
    if norm != path and exists(norm):
        return [Suggestion(norm, "same page once case, encoding, spaces, trailing punctuation or .html is cleaned up")]
    padded = re.sub(r"(?<=/)(\d)(?=/)", r"0\1", norm)
    if padded != norm and exists(padded):
        return [Suggestion(padded, "same page with zero-padded numbers")]
    parts = segments(norm)
    if not parts or parts[-1].isdigit():
        return []  # a bare number (a day, a page) matches too much to mean anything
    wanted = slug_variants(parts[-1])
    exact, fuzzy = [], []
    for candidate in live:
        cparts = segments(candidate)
        if not cparts:
            continue
        if slug_variants(cparts[-1]) & wanted:
            exact.append(candidate)
            continue
        ratio = difflib.SequenceMatcher(None, parts[-1], cparts[-1]).ratio()
        if ratio >= 0.85:
            fuzzy.append((ratio, candidate))

    def section_first(c: str) -> tuple[int, str]:
        return (0 if segments(c)[0] == parts[0] else 1, c)

    out = [Suggestion(c, "same slug") for c in sorted(exact, key=section_first)]
    out += [
        Suggestion(c, f"similar slug ({ratio:.2f})")
        for ratio, c in sorted(fuzzy, key=lambda x: (-x[0], x[1]))[:3]
    ]
    return out[:5]


def source_file(url: str) -> tuple[str | None, str | None]:
    """The content file behind a page URL, if its collection renders aliases."""
    parts = segments(url)
    if not parts:
        return None, None
    collection = ALIAS_COLLECTIONS.get(parts[0])
    if not collection:
        return None, f"/{parts[0]}/ pages don't support aliases in src/pages/[...alias].astro"
    rest = "/".join(parts[1:])
    base = CONTENT / collection
    for candidate in (f"{rest}.md", f"{rest}.mdx", f"{rest}/index.md", f"{rest}/index.mdx"):
        file = base / candidate
        if file.is_file():
            return str(file.relative_to(ROOT)), None
    return None, "no single content file found for this URL"


FRONTMATTER = re.compile(r"\A---\n(.*?)\n---", re.S)


def existing_aliases() -> dict[str, str]:
    """Normalized alias path -> file that declares it."""
    found: dict[str, str] = {}
    for collection in ALIAS_COLLECTIONS.values():
        for file in (CONTENT / collection).rglob("*.md*"):
            match = FRONTMATTER.match(file.read_text(errors="replace"))
            if not match:
                continue
            block = re.search(r"^aliases:\s*\n((?:\s+-.*\n?)+)", match.group(1), re.M)
            for line in (block.group(1).splitlines() if block else []):
                alias = line.strip().lstrip("-").strip().strip("'\"")
                if alias:
                    found[normalize("/" + alias.lstrip("/"))] = str(file.relative_to(ROOT))
    return found


def internal_links(path: str) -> list[str]:
    """Content files that contain this path (a broken link to fix at the source)."""
    needle = path.rstrip("/")
    if len(needle) < 4:
        return []
    result = subprocess.run(
        ["grep", "-rlF", "--include=*.md", "--include=*.mdx", needle, str(CONTENT)],
        capture_output=True,
        text=True,
    )
    hits = []
    for line in result.stdout.splitlines():
        text = Path(line).read_text(errors="replace")
        # Only count real links, not a longer path that starts the same way.
        if re.search(re.escape(needle) + r"/?[)\"'\s#?]", text):
            hits.append(str(Path(line).relative_to(ROOT)))
    return sorted(hits)[:10]


# --- Report -----------------------------------------------------------------


def build_report(days: int, check_all: bool, referrers: bool) -> tuple[dict, list[NotFound]]:
    key = api_key()
    end = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0) + timedelta(hours=1)
    start = end - timedelta(days=days)
    hits = fetch_hits(key, start, end)
    flagged = [
        h
        for h in hits
        if not h.get("event") and (check_all or NOT_FOUND_TITLE in (h.get("title") or ""))
    ]
    with ThreadPoolExecutor(max_workers=8) as pool:
        statuses = list(pool.map(lambda h: live_status(h["path"]), flagged))

    live = sitemap_paths()
    live_set = set(live)
    checked: dict[str, bool] = {}

    def exists(candidate: str) -> bool:
        if candidate in live_set:
            return True
        if candidate not in checked:
            status = live_status(candidate)
            checked[candidate] = status is not None and status < 400
        return checked[candidate]

    aliases = existing_aliases()
    rows: list[NotFound] = []
    for hit, status in zip(flagged, statuses):
        if status is not None and status < 400:
            continue  # fixed since, or (with --check-all) a page that exists
        path = hit["path"]
        row = NotFound(path=path, count=hit["count"], live_status=status)
        row.probe = bool(PROBE.search(path))
        row.alias_pending = aliases.get(normalize(path))
        if not row.probe:
            for s in suggest(path, live, live_set, exists):
                s.source, s.note = source_file(s.url)
                row.suggestions.append(s)
            row.linked_from = internal_links(path)
            if referrers:
                row.referrers = fetch_referrers(key, hit["path_id"], start, end)
                time.sleep(0.3)
        rows.append(row)
    rows.sort(key=lambda r: (-r.count, r.path))
    meta = {
        "site": STATS_URL,
        "start": start.isoformat(),
        "end": end.isoformat(),
        "paths_with_hits": len(hits),
        "checked": len(flagged),
        "still_404": len(rows),
        "patterns": patterns(rows),
    }
    return meta, rows


def patterns(rows: list[NotFound], minimum: int = 3) -> list[dict]:
    """URL shapes (digits generalized to N) that several 404s share."""
    groups: dict[str, list[NotFound]] = {}
    for row in rows:
        if not row.probe:
            groups.setdefault(re.sub(r"\d+", "N", normalize(row.path)), []).append(row)
    out = [
        {
            "shape": shape,
            "paths": len(group),
            "visitors": sum(r.count for r in group),
            "with_suggestion": sum(1 for r in group if r.suggestions),
            "examples": [r.path for r in group[:3]],
        }
        for shape, group in groups.items()
        if len(group) >= minimum
    ]
    return sorted(out, key=lambda g: -g["visitors"])


def print_text(meta: dict, rows: list[NotFound]) -> None:
    print(
        f"GoatCounter {meta['site']}: {meta['start'][:10]} to {meta['end'][:10]}, "
        f"{meta['paths_with_hits']} paths, {meta['checked']} checked, {meta['still_404']} still 404"
    )
    if meta["patterns"]:
        print("\nRepeated shapes (consider one rule instead of many aliases):")
        for g in meta["patterns"]:
            print(
                f"  {g['shape']}  {g['paths']} paths, {g['visitors']} visitors, "
                f"{g['with_suggestion']} with a target; e.g. {', '.join(g['examples'])}"
            )
    for row in rows:
        status = row.live_status if row.live_status is not None else "unreachable"
        print(f"\n{row.path}  ({row.count} visitors, live {status})")
        if row.probe:
            print("  looks like a scanner probe; ignore")
            continue
        if row.alias_pending:
            print(f"  already an alias in {row.alias_pending} (not deployed yet?)")
        for s in row.suggestions:
            where = s.source or s.note or ""
            print(f"  -> {s.url}  [{s.reason}]  {where}")
        if not row.suggestions:
            print("  no likely target in the sitemap")
        for file in row.linked_from:
            print(f"  linked from {file}")
        if row.referrers:
            print("  referrers: " + ", ".join(f"{name} ({count})" for name, count in row.referrers))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--days", type=int, default=30, help="window to look back over (default 30)")
    parser.add_argument(
        "--check-all",
        action="store_true",
        help="recheck every path live, not just those GoatCounter titled 404 (finds pages that broke later)",
    )
    parser.add_argument("--no-referrers", action="store_true", help="skip the per-path referrer lookups")
    parser.add_argument("--json", action="store_true", help="print JSON instead of text")
    args = parser.parse_args(argv)

    meta, rows = build_report(args.days, args.check_all, not args.no_referrers)
    if args.json:
        json.dump({**meta, "not_found": [asdict(r) for r in rows]}, sys.stdout, indent=2)
        print()
    else:
        print_text(meta, rows)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
