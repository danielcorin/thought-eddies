#!/usr/bin/env python3

"""Copy GoatCounter's history into the analytics database.

GoatCounter exports a ZIP of JSON Lines files with a count for every hour, path,
and referrer. This reads the export, writes the SQL that fills the
``goatcounter_hits`` table, loads it with Wrangler, and checks the totals in the
database against the export's. It replaces everything it loaded before, so it
can run again at any time.

The repository is public and the export names the account's email, so exports
stay in ``~/.cache/thought-eddies/goatcounter``.

The API key is the one ``goatcounter_404s.py`` uses.

Examples:
    python3 scripts/import_goatcounter.py --export   # new export (one an hour), local database
    python3 scripts/import_goatcounter.py            # newest export on disk, local database
    python3 scripts/import_goatcounter.py --remote   # newest export on disk, production
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import time
import zipfile
from collections import Counter
from pathlib import Path
from typing import Iterator
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from goatcounter_404s import NOT_FOUND_TITLE, STATS_URL, USER_AGENT, api_key

ROOT = Path(__file__).resolve().parents[1]
WORKER = ROOT / "analytics"
CACHE = Path.home() / ".cache" / "thought-eddies" / "goatcounter"
SITE = "danielcorin.com"
DATABASE = "analytics"
# D1 refuses a statement over 100 KB.
STATEMENT_BYTES = 90_000

Row = tuple[str, str, str, str, int, int]  # hour, path, ref, title, missing, count


# --- Export -----------------------------------------------------------------


def call(key: str, method: str, path: str, body: dict | None = None) -> bytes:
    request = Request(
        f"{STATS_URL}/api/v0{path}",
        method=method,
        data=json.dumps(body).encode() if body is not None else None,
        headers={
            "Authorization": f"Bearer {key}",
            "Content-Type": "application/json",
            "User-Agent": USER_AGENT,
        },
    )
    # Connections hang now and then. Only reads are safe to send twice.
    for attempt in range(4 if method == "GET" else 1):
        try:
            with urlopen(request, timeout=60) as response:
                return response.read()
        except HTTPError as error:
            sys.exit(f"GoatCounter {method} {path}: HTTP {error.code}: {error.read().decode(errors='replace')[:300]}")
        except (URLError, TimeoutError) as error:
            reason = error
            time.sleep(1)
    sys.exit(f"GoatCounter didn't answer {method} {path}: {reason}")


def download_export() -> Path:
    key = api_key()
    export = json.loads(call(key, "POST", "/export", {"format": "json"}))
    print(f"Export {export['id']} started")
    while not export.get("finished_at"):
        time.sleep(3)
        export = json.loads(call(key, "GET", f"/export/{export['id']}"))
        if export.get("error"):
            sys.exit(f"GoatCounter's export failed: {export['error']}")
    CACHE.mkdir(parents=True, exist_ok=True, mode=0o700)
    file = CACHE / f"export-{export['id']}.zip"
    file.write_bytes(call(key, "GET", f"/export/{export['id']}/download"))
    file.chmod(0o600)
    print(f"Saved {file}")
    return file


def newest_export() -> Path:
    files = sorted(CACHE.glob("export-*.zip"), key=lambda f: f.stat().st_mtime)
    if not files:
        sys.exit(f"No export in {CACHE}. Run again with --export.")
    return files[-1]


# --- Reading ----------------------------------------------------------------


def read_lines(archive: zipfile.ZipFile, name: str) -> Iterator[dict]:
    member = next((n for n in archive.namelist() if n.split("/")[-1] == name), None)
    if member is None:
        sys.exit(f"The export has no {name}")
    with archive.open(member) as file:
        for line in file:
            if line.strip():
                yield json.loads(line)


def read_rows(file: Path) -> tuple[list[Row], int]:
    """The export's hourly counts, and how many counts belong to click events."""
    with zipfile.ZipFile(file) as archive:
        paths = {p["id"]: p for p in read_lines(archive, "paths.jsonl")}
        refs = {r["id"]: r["ref"] for r in read_lines(archive, "refs.jsonl")}
        counts: Counter[tuple[str, str, str]] = Counter()
        titles: dict[str, str] = {}
        events = 0
        for stat in read_lines(archive, "hit_stats.jsonl"):
            path = paths[stat["path_id"]]
            if path.get("event"):
                events += stat["count"]
                continue
            titles[path["path"]] = path.get("title") or ""
            counts[stat["hour"], path["path"], refs[stat["ref_id"]]] += stat["count"]
    return [
        (hour, path, ref, titles[path], int(NOT_FOUND_TITLE in titles[path]), count)
        for (hour, path, ref), count in sorted(counts.items())
    ], events


# --- SQL --------------------------------------------------------------------


def quote(value: str | int) -> str:
    if isinstance(value, int):
        return str(value)
    return "'" + value.replace("\0", "").replace("'", "''") + "'"


def statements(rows: list[Row]) -> Iterator[str]:
    yield f"DELETE FROM goatcounter_hits WHERE site = {quote(SITE)};"
    head = "INSERT INTO goatcounter_hits (site, hour, path, ref, title, missing, count) VALUES\n"
    values: list[str] = []
    size = 0
    for row in rows:
        value = f"({', '.join(map(quote, (SITE, *row)))})"
        if values and size + len(value.encode()) > STATEMENT_BYTES:
            yield head + ",\n".join(values) + ";"
            values, size = [], 0
        values.append(value)
        size += len(value.encode()) + 2
    if values:
        yield head + ",\n".join(values) + ";"


def wrangler(*args: str) -> str:
    # Naming the config matters: once the blog is built, Wrangler finds the
    # blog's generated one too and refuses to choose.
    result = subprocess.run(
        ["pnpm", "exec", "wrangler", "-c", "wrangler.jsonc", "d1", "execute", DATABASE, *args],
        cwd=WORKER,
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        sys.exit(f"Wrangler failed:\n{result.stdout[-2000:]}\n{result.stderr[-2000:]}")
    return result.stdout


def database_totals(target: str) -> dict:
    query = (
        "SELECT COUNT(*) AS rows, COALESCE(SUM(count), 0) AS visits, "
        "COALESCE(SUM(CASE WHEN missing THEN count END), 0) AS missing, "
        f"MIN(hour) AS first, MAX(hour) AS last FROM goatcounter_hits WHERE site = {quote(SITE)}"
    )
    return json.loads(wrangler(target, "--json", "--command", query))[0]["results"][0]


def export_totals(rows: list[Row]) -> dict:
    return {
        "rows": len(rows),
        "visits": sum(r[5] for r in rows),
        "missing": sum(r[5] for r in rows if r[4]),
        "first": min((r[0] for r in rows), default=None),
        "last": max((r[0] for r in rows), default=None),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--export", action="store_true", help="make and download a new export first")
    parser.add_argument("--file", type=Path, help="an export to load (default: the newest on disk)")
    parser.add_argument("--remote", action="store_true", help="load production instead of the local database")
    args = parser.parse_args(argv)

    file = download_export() if args.export else args.file or newest_export()
    rows, events = read_rows(file)
    if not rows:
        sys.exit(f"{file} has no visits; nothing was changed")
    expected = export_totals(rows)
    print(f"{file.name}: {expected}" + (f", leaving out {events} click events" if events else ""))

    sql = file.with_suffix(".sql")
    sql.write_text("\n".join(statements(rows)) + "\n")
    sql.chmod(0o600)
    target = "--remote" if args.remote else "--local"
    wrangler(target, "--yes", "--file", str(sql))
    sql.unlink()

    loaded = database_totals(target)
    if loaded != expected:
        sys.exit(f"The database doesn't match the export: {loaded}")
    print(f"Loaded into the {target[2:]} database; totals match")
    return 0


if __name__ == "__main__":
    sys.exit(main())
