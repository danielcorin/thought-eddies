#!/usr/bin/env python3

"""
Build the data behind the /projects timeline from git history: the repos under
~/dev plus every repo the configured GitHub owners have (forks aside), copied
into a local cache so a project counts even when it isn't checked out.

The output accumulates: each project has a stable id from its root commit, and
a project a run no longer finds keeps the data an earlier run published.

The repository for this site is public, so everything this script writes is
public. A project shows its name only when its GitHub repository is public or
it has a write-up under src/content/projects; every other project shows only
its category, dates, and commit and line counts. No repository path, remote,
or private name reaches the output, and the script refuses to write a file
that contains any text other than category names, public names, their links,
ids, and dates.

Categories come from `scripts/project_timeline.toml` (committed, so it names
directories and public repositories only) and an optional private file,
`~/.config/thought-eddies/project-timeline.toml`, that can categorize private
repositories by their path under ~/dev or their GitHub `owner/name`, and
exclude repos entirely:

    exclude = ["owner/automated-data-repo"]

    [repos]
    "some-private-repo" = "Agents & LLMs"
    "owner/another-private-repo" = "Games"

Usage:
    sync_project_timeline.py [--dry-run] [--dev-root PATH] [--output PATH]
"""

from __future__ import annotations

import argparse
import fnmatch
import hashlib
import json
import os
import re
import subprocess
import sys
import tomllib
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CONFIG_PATH = ROOT / "scripts" / "project_timeline.toml"
PRIVATE_CONFIG_PATH = Path("~/.config/thought-eddies/project-timeline.toml").expanduser()
OUTPUT_PATH = ROOT / "src" / "data" / "project-timeline.json"
PROJECT_PAGES = ROOT / "src" / "content" / "projects"

# Vendored and generated files aren't our work: a commit that only touches them
# doesn't count, and their lines never do. Data files are our work but not code,
# so they count toward commits and not lines. A single one of either can
# outweigh months of real work.
LOCKFILE = re.compile(
    r"(^|/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|uv\.lock|"
    r"poetry\.lock|Gemfile\.lock|Package\.resolved|go\.sum|[^/]*\.lock)$"
)
SKIPPED_DIRS = re.compile(
    r"(^|/)(Generated|generated|__generated__|node_modules|vendor|dist|build|\.build|DerivedData|"
    r"\.next|\.astro|\.svelte-kit|__pycache__|Pods|third_party|"
    # Older layouts for checked-in libraries: Bower, js/lib folders, Django's admin assets.
    r"bower_components|jspm_packages|js/libs?|js/vendor|static/admin)/"
)
# Well-known libraries committed as single files (jquery.js, bootstrap.min.css, moment-with-locales.js).
LIBRARY_FILE = re.compile(
    r"(^|/)(jquery|bootstrap|handlebars|moment|backbone|underscore|lodash|require|mocha|chai|d3|angular|react|"
    r"react-dom|vue|pure|normalize|foundation|modernizr|prism)([.-][\w.-]*)?\.(js|css)$",
    re.IGNORECASE,
)
DATA_EXTENSIONS = {
    "json", "jsonl", "csv", "tsv", "txt", "svg", "map", "pbxproj", "xcstrings", "ipynb", "lock", "snap", "log",
}
BOILERPLATE_PREFIXES = ("THIRD_PARTY", "LICENSE", "NOTICE", "CHANGELOG")
ISO_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
PROJECT_ID = re.compile(r"^[0-9a-f]{12}$")


def is_vendored(path: str) -> bool:
    """Lockfiles, checked-in libraries, build output, generated code, and license boilerplate."""
    if LOCKFILE.search(path) or SKIPPED_DIRS.search(path) or LIBRARY_FILE.search(path):
        return True
    name = path.rsplit("/", 1)[-1]
    return ".min." in name or ".generated." in name or name.startswith(BOILERPLATE_PREFIXES)


def counts_toward_lines(path: str) -> bool:
    if is_vendored(path):
        return False
    name = path.rsplit("/", 1)[-1]
    extension = name.rsplit(".", 1)[-1].lower() if "." in name else ""
    return extension not in DATA_EXTENSIONS


# ── configuration ──────────────────────────────────────────────────────────


@dataclass
class Config:
    dev_root: Path
    authors: set[str]
    categories: list[str]
    default_category: str
    swift_category: str | None
    skip: list[str]
    prefixes: dict[str, str]
    repos: dict[str, str]  # public: GitHub repo name → category; private: dev-root path or owner/name → category
    emails: set[str] = field(default_factory=set)  # read from git config at run time, never committed
    github_owners: list[str] = field(default_factory=list)
    cache_dir: Path = Path("~/.cache/thought-eddies/project-timeline").expanduser()
    max_clone_mb: int = 500
    exclude: set[str] = field(default_factory=set)  # dev-root paths or owner/name, lowercased (private file)

    def category_index(self, name: str) -> int:
        if name not in self.categories:
            raise SystemExit(f"Unknown category {name!r}; add it to `categories` in {CONFIG_PATH.name}")
        return self.categories.index(name)


def local_emails() -> set[str]:
    """This Mac's git identity, so commits an agent made under another name but with our email count."""
    result = subprocess.run(["git", "config", "--global", "--get-all", "user.email"], capture_output=True, text=True)
    return {e.strip().lower() for e in result.stdout.splitlines() if e.strip()}


def load_config(path: Path = CONFIG_PATH, private_path: Path = PRIVATE_CONFIG_PATH) -> Config:
    data = tomllib.loads(path.read_text())
    repos = dict(data.get("repos", {}))
    exclude = {e.lower() for e in data.get("exclude", [])}
    if private_path.exists():
        private = tomllib.loads(private_path.read_text())
        repos.update(private.get("repos", {}))
        exclude |= {e.lower() for e in private.get("exclude", [])}
    return Config(
        dev_root=Path(data.get("dev_root", "~/dev")).expanduser(),
        authors={a.lower() for a in data["authors"]},
        emails=local_emails(),
        categories=list(data["categories"]),
        default_category=data["default_category"],
        swift_category=data.get("swift_category"),
        skip=list(data.get("skip", [])),
        prefixes=dict(data.get("prefixes", {})),
        repos=repos,
        github_owners=list(data.get("github_owners", [])),
        cache_dir=Path(data.get("cache_dir", "~/.cache/thought-eddies/project-timeline")).expanduser(),
        max_clone_mb=int(data.get("max_clone_mb", 500)),
        exclude=exclude,
    )


# ── git ────────────────────────────────────────────────────────────────────


def git(repo: Path, *args: str) -> str:
    result = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True)
    return result.stdout if result.returncode == 0 else ""


def find_repos(dev_root: Path, skip: list[str], max_depth: int = 2) -> list[Path]:
    """Repositories one or two folders under dev_root, nested ones included. Worktrees (a .git file) are skipped."""
    found = []

    def walk(directory: Path, depth: int) -> None:
        if (directory / ".git").is_dir():
            found.append(directory)
        if depth == max_depth:
            return
        try:
            children = sorted(p for p in directory.iterdir() if p.is_dir() and not p.is_symlink())
        except OSError:
            return
        for child in children:
            if child.name.startswith(".") or any(fnmatch.fnmatch(child.name, pattern) for pattern in skip):
                continue
            walk(child, depth + 1)

    walk(dev_root, 0)
    return [repo for repo in found if repo != dev_root]


@dataclass
class Week:
    commits: int = 0
    added: int = 0
    deleted: int = 0


@dataclass
class RepoHistory:
    path: Path
    rel: str
    remote_slug: str | None  # "owner/name" for GitHub remotes
    roots: list[str]
    mine: int = 0
    total: int = 0
    days: dict[str, Week] = field(default_factory=lambda: defaultdict(Week))
    files: list[str] = field(default_factory=list)


def github_slug(url: str) -> str | None:
    match = re.match(r"^(?:git@github\.com:|https://github\.com/|ssh://git@github\.com/)([^/]+/[^/]+?)(?:\.git)?/?$", url.strip())
    return match.group(1) if match else None


def is_mine(author: str, authors: set[str], emails: set[str]) -> bool:
    name, _, email = author.partition("|")
    return name.strip().lower() in authors or email.strip().lower() in emails


def read_history(repo: Path, rel: str, nested: list[str], authors: set[str], emails: set[str] = frozenset()) -> RepoHistory:
    """Commits by `authors` (or `emails`), per day, with lines added and removed. Paths inside nested repos belong to them.

    `rel` is the repo's path under the dev root, or `owner/name` for a cached GitHub mirror.
    """
    roots = sorted(git(repo, "rev-list", "--max-parents=0", "HEAD").split())
    history = RepoHistory(
        path=repo,
        rel=rel,
        remote_slug=github_slug(git(repo, "remote", "get-url", "origin")),
        roots=roots,
    )
    # Authors first: reading every file change of a large clone that isn't ours takes minutes.
    names = git(repo, "log", "--no-merges", "--format=%an|%ae").splitlines()
    mine = sum(is_mine(name, authors, emails) for name in names)
    if not mine or mine < 0.5 * len(names):
        history.total = len(names)
        history.mine = mine
        return history
    log = git(repo, "log", "--no-merges", "--format=format:@%as|%an|%ae", "--numstat")
    current = None

    def finish() -> None:
        if current is None or not current["touched"]:
            return
        history.total += 1
        if current["mine"]:
            history.mine += 1
            day = history.days[current["date"]]
            day.commits += 1
            day.added += current["added"]
            day.deleted += current["deleted"]

    for line in log.splitlines():
        if line.startswith("@"):
            finish()
            day, author = line[1:].split("|", 1)
            current = {"date": day, "mine": is_mine(author, authors, emails), "touched": False, "added": 0, "deleted": 0}
            continue
        parts = line.split("\t")
        if current is None or len(parts) < 3:
            continue
        path = parts[2]
        if "=>" in path:  # renames: count the new path
            path = re.sub(r"\{[^}]*=> ([^}]*)\}", r"\1", path).split(" => ")[-1]
        if any(path == n or path.startswith(n + "/") for n in nested) or is_vendored(path):
            continue  # a commit counts only if it touches a file of our own
        current["touched"] = True
        if counts_toward_lines(path) and parts[0].isdigit() and parts[1].isdigit():
            current["added"] += int(parts[0])
            current["deleted"] += int(parts[1])
    finish()
    tracked = git(repo, "ls-tree", "-r", "--name-only", "HEAD").splitlines()
    history.files = [f for f in tracked if not any(f.startswith(n + "/") for n in nested)]
    return history


# ── GitHub visibility ──────────────────────────────────────────────────────


@dataclass
class GitHubRepo:
    slug: str  # owner/name as GitHub spells it
    visibility: str  # PUBLIC or PRIVATE (INTERNAL counts as private)
    fork: bool = False
    empty: bool = False
    size_kb: int = 0


def list_github(owners: set[str]) -> dict[str, GitHubRepo]:
    """Every repo the gh CLI can list for `owners`, keyed by lowercased `owner/name`."""
    repos = {}
    for owner in sorted(owners):
        result = subprocess.run(
            ["gh", "repo", "list", owner, "--limit", "4000", "--json", "nameWithOwner,visibility,isFork,isEmpty,diskUsage"],
            capture_output=True, text=True,
        )
        if result.returncode != 0:
            if "auth" in result.stderr.lower():
                raise SystemExit(f"gh is not signed in: {result.stderr.strip()}")
            continue  # an owner we can't list: its repos stay unnamed
        for repo in json.loads(result.stdout):
            repos[repo["nameWithOwner"].lower()] = GitHubRepo(
                slug=repo["nameWithOwner"],
                visibility=repo["visibility"].upper(),
                fork=repo.get("isFork", False),
                empty=repo.get("isEmpty", False),
                size_kb=repo.get("diskUsage") or 0,
            )
    return repos


def visibility_of(github: dict[str, GitHubRepo]) -> dict[str, str]:
    return {slug: repo.visibility for slug, repo in github.items()}


def mirror(slug: str, cache_dir: Path, source: str | None = None) -> Path | None:
    """A bare copy of a GitHub repo in the cache, cloned once and fetched after. `source` overrides the URL (tests)."""
    path = cache_dir / f"{slug.lower()}.git"
    if path.exists():
        fetched = subprocess.run(
            ["git", "-C", str(path), "fetch", "--quiet", "--prune", "origin", "+refs/heads/*:refs/heads/*"],
            capture_output=True, text=True,
        )
        return path if fetched.returncode == 0 or git(path, "rev-parse", "HEAD") else None
    path.parent.mkdir(parents=True, exist_ok=True)
    if source:
        command = ["git", "clone", "--bare", "--quiet", source, str(path)]
    else:
        command = ["gh", "repo", "clone", slug, str(path), "--", "--bare", "--quiet"]
    cloned = subprocess.run(command, capture_output=True, text=True)
    if cloned.returncode != 0:
        print(f"Couldn't copy a GitHub repo: {cloned.stderr.strip()[:200]}", file=sys.stderr)
        return None
    return path


def public_name(slug: str | None, visibility: dict[str, str]) -> str | None:
    """The public GitHub name for a repo: its own, or the public twin of a `<name>-src` repo."""
    if not slug:
        return None
    if visibility.get(slug.lower()) == "PUBLIC":
        return slug.split("/", 1)[1]
    if slug.lower().endswith("-src"):
        twin = slug[: -len("-src")]
        if visibility.get(twin.lower()) == "PUBLIC":
            return twin.split("/", 1)[1]
    return None


# ── building the document ──────────────────────────────────────────────────


def category_for(group: list[RepoHistory], name: str | None, config: Config) -> int:
    for history in group:
        if history.rel in config.repos:
            return config.category_index(config.repos[history.rel])
    if name and name in config.repos:
        return config.category_index(config.repos[name])
    for history in group:
        for prefix, category in config.prefixes.items():
            if history.rel.startswith(prefix):
                return config.category_index(category)
    if config.swift_category:
        code = [f for f in group[0].files if f.rsplit(".", 1)[-1] in {"swift", "ts", "tsx", "js", "py", "rs", "go", "svelte", "astro"}]
        if code and sum(f.endswith(".swift") for f in code) / len(code) >= 0.4:
            return config.category_index(config.swift_category)
    return config.category_index(config.default_category)


@dataclass
class Page:
    path: str  # /projects/<slug>
    title: str


def project_pages(directory: Path = PROJECT_PAGES) -> dict[str, Page]:
    """Write-ups under src/content/projects, keyed by lowercased slug. They are public, so their titles are too."""
    pages = {}
    if not directory.is_dir():
        return pages
    for folder in sorted(p for p in directory.iterdir() if p.is_dir()):
        title = folder.name
        for index in (folder / "index.md", folder / "index.mdx"):
            if index.exists():
                match = re.search(r"^title:\s*['\"]?(.+?)['\"]?\s*$", index.read_text(), re.MULTILINE)
                if match:
                    title = re.sub(r"\s*\(\d{4}\)$", "", match.group(1))  # "Tarn (2025)" → "Tarn"
                break
        if (folder / "index.md").exists() or (folder / "index.mdx").exists():
            pages[folder.name.lower()] = Page(path=f"/projects/{folder.name}", title=title)
    return pages


def page_for(group: list[RepoHistory], pages: dict[str, Page]) -> Page | None:
    """A write-up whose slug matches the project's folder or GitHub repo name (a `-src` suffix aside)."""
    for history in group:
        names = {history.rel.rsplit("/", 1)[-1]}
        if history.remote_slug:
            names.add(history.remote_slug.split("/", 1)[1])
        for name in names:
            key = name.lower().removesuffix(".git").removesuffix("-src")
            if key in pages:
                return pages[key]
    return None


def root_counts(histories: list[RepoHistory]) -> dict[str, int]:
    counts: dict[str, int] = defaultdict(int)
    for history in histories:
        for root in history.roots:
            counts[root] += 1
    return counts


def identity(history: RepoHistory, counts: dict[str, int]) -> str:
    """A stable, opaque id: a hash of the repo's own root commit (or its path when it has none of its own)."""
    own = sorted(r for r in history.roots if counts[r] < 3)
    key = own[0] if own else f"path:{history.rel}"
    return hashlib.sha256(f"project-timeline:{key}".encode()).hexdigest()[:12]


def group_copies(histories: list[RepoHistory]) -> list[list[RepoHistory]]:
    """Repos that share a root commit are copies of one project (a mirror, a second clone).

    A root shared by three or more repos is common ancestry instead (apps split out of a
    monorepo, a template), so it doesn't join them.
    """
    counts = defaultdict(int)
    for history in histories:
        for root in history.roots:
            counts[root] += 1
    groups: list[tuple[set[str], list[RepoHistory]]] = []
    for history in histories:
        roots = {r for r in history.roots if counts[r] < 3} or {history.rel}
        matches = [g for g in groups if g[0] & roots]
        merged_roots, merged = set(roots), [history]
        for g in matches:
            merged_roots |= g[0]
            merged += g[1]
            groups.remove(g)
        groups.append((merged_roots, merged))
    return [members for _, members in groups]


def build_document(
    histories: list[RepoHistory],
    visibility: dict[str, str],
    config: Config,
    pages: dict[str, Page],
    previous: dict | None = None,
) -> dict:
    # Projects of our own: mostly our commits. Clones of other people's work drop out here.
    own = [h for h in histories if h.days and h.mine >= 0.5 * h.total]
    counts = root_counts(own)
    # Copies of one project (a public mirror and its -src repo, a second clone) share a root commit.
    groups = group_copies(own)

    projects = []
    seen: set[str] = set()  # ids of every repo found this run, so earlier rows for them aren't kept twice
    for group in groups:
        group.sort(key=lambda h: -h.mine)
        primary = group[0]
        ids = [identity(h, counts) for h in group]
        seen.update(ids)
        project = {"id": ids[0]}
        name = next((n for n in (public_name(h.remote_slug, visibility) for h in group) if n), None)
        page = page_for(group, pages)
        project["category"] = category_for(group, name, config)
        if name:
            project["name"] = name
            public_slug = next(h.remote_slug for h in group if public_name(h.remote_slug, visibility) == name)
            if visibility.get(public_slug.lower()) != "PUBLIC":
                public_slug = public_slug[: -len("-src")]
            project["url"] = f"https://github.com/{public_slug}"
        elif page:
            project["name"] = page.title
        if page:
            project["page"] = page.path
        weeks: dict[date, Week] = defaultdict(Week)
        for day, totals in primary.days.items():
            week = weeks[monday(date.fromisoformat(day))]
            week.commits += totals.commits
            week.added += totals.added
            week.deleted += totals.deleted
        days = sorted(primary.days)
        project.update(first=days[0], last=days[-1])
        project["_weeks"] = weeks
        projects.append(project)

    projects += kept_from(previous, seen, visibility, pages, config)

    projects.sort(key=lambda p: (p["first"], p["last"], p.get("name", ""), p["id"]))
    epoch = monday(date.fromisoformat(projects[0]["first"])) if projects else date.today()
    for project in projects:
        weeks = project.pop("_weeks")
        project["commits"] = sum(w.commits for w in weeks.values())
        project["added"] = sum(w.added for w in weeks.values())
        project["deleted"] = sum(w.deleted for w in weeks.values())
        project["weeks"] = [[(d - epoch).days // 7, w.commits, w.added, w.deleted] for d, w in sorted(weeks.items())]

    return {
        "asOf": max((p["last"] for p in projects), default=epoch.isoformat()),
        "weekEpoch": epoch.isoformat(),
        "categories": config.categories,
        "projects": projects,
    }


def kept_from(previous: dict | None, seen: set[str], visibility: dict[str, str], pages: dict[str, Page], config: Config) -> list[dict]:
    """Projects an earlier run published that this run didn't find: their data stays.

    Names and links are checked again, so a repo that went private or a write-up that
    was removed takes its name with it.
    """
    if not previous or not previous.get("projects"):
        return []
    epoch = date.fromisoformat(previous["weekEpoch"])
    old_categories = previous.get("categories", [])
    public = {slug.split("/", 1)[1].lower() for slug, v in visibility.items() if v == "PUBLIC"}
    page_paths = {p.path for p in pages.values()}
    titles = {p.title for p in pages.values()}
    kept = []
    for old in previous["projects"]:
        if not PROJECT_ID.match(str(old.get("id", ""))) or old["id"] in seen:
            continue
        category = old_categories[old["category"]] if old.get("category", -1) < len(old_categories) else None
        project = {
            "id": old["id"],
            "category": config.category_index(category if category in config.categories else config.default_category),
        }
        url = old.get("url")
        url_ok = bool(url) and visibility.get(url.removeprefix("https://github.com/").lower()) == "PUBLIC"
        page_ok = old.get("page") in page_paths
        name = old.get("name")
        if name and ((url_ok and name.lower() in public) or (page_ok and name in titles)):
            project["name"] = name
            if url_ok:
                project["url"] = url
            if page_ok:
                project["page"] = old["page"]
        elif page_ok:
            project["page"] = old["page"]
            project["name"] = next(p.title for p in pages.values() if p.path == old["page"])
        weeks: dict[date, Week] = {}
        for w, c, a, d in old["weeks"]:
            weeks[epoch + timedelta(days=7 * w)] = Week(c, a, d)
        project.update(first=old["first"], last=old["last"], _weeks=weeks)
        kept.append(project)
    return kept


def monday(day: date) -> date:
    return day - timedelta(days=day.weekday())


def check_public_safety(document: dict, visibility: dict[str, str], pages: dict[str, Page] | None = None) -> None:
    """Fail unless every string in the document is a category, a date, an id, or a public name, link, or write-up."""
    pages = pages or {}
    public = {slug.split("/", 1)[1].lower() for slug, v in visibility.items() if v == "PUBLIC"}
    titles = {p.title for p in pages.values()}
    page_paths = {p.path for p in pages.values()}
    allowed = set(document["categories"])
    problems = []
    for project in document["projects"]:
        if not PROJECT_ID.match(str(project.get("id", ""))):
            problems.append(f"project without a valid id: {project.get('id')!r}")
        else:
            allowed.add(project["id"])
        name = project.get("name")
        url = project.get("url")
        page = project.get("page")
        if page is not None:
            if page not in page_paths:
                problems.append(f"{page!r} is not a write-up")
            allowed.add(page)
        if url is not None:
            if visibility.get(url.removeprefix("https://github.com/").lower()) != "PUBLIC":
                problems.append(f"{url!r} is not a known public repo")
            allowed.add(url)
        if name is not None:
            if name.lower() not in public and name not in titles:
                problems.append(f"{name!r} is named but has neither a public repo nor a write-up")
            allowed.add(name)

    def walk(value) -> None:
        if isinstance(value, dict):
            for key, inner in value.items():
                walk(inner)
        elif isinstance(value, list):
            for inner in value:
                walk(inner)
        elif isinstance(value, str) and value not in allowed and not ISO_DATE.match(value):
            problems.append(f"unexpected text {value!r}")

    walk(document)
    if problems:
        raise SystemExit("Refusing to write the project timeline:\n  " + "\n  ".join(sorted(set(problems))))


def render(document: dict) -> str:
    # One project per line keeps diffs readable without pretty-printing every number.
    lines = ["{"]
    for key in ("asOf", "weekEpoch", "categories"):
        lines.append(f"  {json.dumps(key)}: {json.dumps(document[key], ensure_ascii=False)},")
    lines.append('  "projects": [')
    rows = [f"    {json.dumps(p, ensure_ascii=False, separators=(',', ':'))}" for p in document["projects"]]
    lines.append(",\n".join(rows))
    lines.append("  ]")
    lines.append("}")
    return "\n".join(lines) + "\n"


def summarize(document: dict, previous: dict | None) -> str:
    projects = document["projects"]
    named = [p["name"] for p in projects if "name" in p]
    unnamed = defaultdict(int)
    for p in projects:
        if "name" not in p:
            unnamed[document["categories"][p["category"]]] += 1
    out = [
        f"{len(projects)} projects, {sum(p['commits'] for p in projects):,} commits, "
        f"{sum(p['added'] for p in projects):,} lines added, through {document['asOf']}",
        f"Named (public repos and write-ups), {len(named)}: {', '.join(sorted(named, key=str.lower))}",
        "Unnamed: " + ", ".join(f"{n} {c}" for c, n in sorted(unnamed.items())),
    ]
    if previous:
        before = {p["name"] for p in previous.get("projects", []) if "name" in p}
        if added := sorted(set(named) - before):
            out.append("Newly named: " + ", ".join(added))
        if removed := sorted(before - set(named)):
            out.append("No longer named: " + ", ".join(removed))
    return "\n".join(out)


def excluded(history: RepoHistory, config: Config) -> bool:
    return history.rel.lower() in config.exclude or (history.remote_slug or "").lower() in config.exclude


def collect_local(config: Config) -> list[RepoHistory]:
    """Repos one or two folders under the dev root."""
    repos = find_repos(config.dev_root, config.skip)
    histories = []
    for repo in repos:
        nested = [r.relative_to(repo).as_posix() for r in repos if r != repo and repo in r.parents]
        history = read_history(repo, repo.relative_to(config.dev_root).as_posix(), nested, config.authors, config.emails)
        if not excluded(history, config):
            histories.append(history)
    return histories


def collect_github(config: Config, github: dict[str, GitHubRepo], local: list[RepoHistory], source=None) -> list[RepoHistory]:
    """Cached copies of the configured owners' GitHub repos that aren't checked out locally.

    `source(slug)` overrides where a repo is cloned from (tests).
    """
    checked_out = {h.remote_slug.lower() for h in local if h.remote_slug}
    owners = {o.lower() for o in config.github_owners}
    wanted = [
        repo for key, repo in sorted(github.items())
        if key.split("/")[0] in owners
        and not repo.fork and not repo.empty
        and key not in checked_out and key not in config.exclude
        and repo.size_kb <= config.max_clone_mb * 1024
    ]
    with ThreadPoolExecutor(max_workers=6) as pool:
        paths = list(pool.map(lambda r: mirror(r.slug, config.cache_dir, source(r.slug) if source else None), wanted))
    histories = []
    for repo, path in zip(wanted, paths):
        if path:
            history = read_history(path, repo.slug, [], config.authors, config.emails)
            history.remote_slug = repo.slug
            histories.append(history)
    return histories


def collect(config: Config, github: dict[str, GitHubRepo] | None = None, source=None) -> list[RepoHistory]:
    local = collect_local(config)
    return local + collect_github(config, github or {}, local, source)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--dry-run", action="store_true", help="print a summary without writing")
    parser.add_argument("--dev-root", type=Path, help="override dev_root from the config")
    parser.add_argument("--output", type=Path, default=OUTPUT_PATH)
    args = parser.parse_args(argv)

    config = load_config()
    if args.dev_root:
        config.dev_root = args.dev_root.expanduser()
    local = collect_local(config)
    # Owners to list: the configured ones, plus whoever owns the remote of a local project of ours.
    owners = set(config.github_owners) | {h.remote_slug.split("/")[0] for h in local if h.remote_slug and h.days}
    github = list_github(owners)
    histories = local + collect_github(config, github, local)
    visibility = visibility_of(github)
    pages = project_pages()
    previous = json.loads(args.output.read_text()) if args.output.exists() else None
    document = build_document(histories, visibility, config, pages, previous)
    check_public_safety(document, visibility, pages)

    print(summarize(document, previous))
    if previous:
        before = {p.get("id") for p in previous.get("projects", [])}
        own = [h for h in histories if h.days and h.mine >= 0.5 * h.total]
        counts = root_counts(own)
        found = {identity(h, counts) for h in own}
        kept = [p for p in document["projects"] if p["id"] in before and p["id"] not in found]
        if kept:
            print(f"Kept from earlier runs (not found this time): {len(kept)}")
    text = render(document)
    if args.dry_run:
        print("Dry run: nothing written")
    elif args.output.exists() and args.output.read_text() == text:
        print(f"{args.output.relative_to(ROOT)} is up to date")
    else:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(text)
        print(f"Wrote {args.output.relative_to(ROOT) if args.output.is_relative_to(ROOT) else args.output}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
