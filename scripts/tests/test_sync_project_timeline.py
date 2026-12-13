import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import sync_project_timeline as timeline


def git(repo: Path, *args: str, author: str = "Dan Corin", day: str = "2026-01-05") -> None:
    env = {
        **os.environ,
        "GIT_AUTHOR_NAME": author,
        "GIT_AUTHOR_EMAIL": "author@example.com",
        "GIT_COMMITTER_NAME": author,
        "GIT_COMMITTER_EMAIL": "author@example.com",
        "GIT_AUTHOR_DATE": f"{day}T12:00:00",
        "GIT_COMMITTER_DATE": f"{day}T12:00:00",
        "GIT_CONFIG_GLOBAL": os.devnull,
        "GIT_CONFIG_NOSYSTEM": "1",
    }
    subprocess.run(["git", "-C", str(repo), *args], check=True, capture_output=True, env=env)


def commit(repo: Path, files: dict[str, str], author: str = "Dan Corin", day: str = "2026-01-05") -> None:
    for name, text in files.items():
        path = repo / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
    git(repo, "add", "-A")
    git(repo, "commit", "-q", "-m", "change", author=author, day=day)


def make_repo(root: Path, rel: str, remote: str | None = None) -> Path:
    repo = root / rel
    repo.mkdir(parents=True)
    git(repo, "init", "-q", "-b", "main")
    if remote:
        git(repo, "remote", "add", "origin", remote)
    return repo


def lines(n: int) -> str:
    return "".join(f"line {i}\n" for i in range(n))


def config(root: Path, **overrides) -> timeline.Config:
    values = dict(
        dev_root=root,
        authors={"dan corin", "daniel corin"},
        categories=["Mac & iOS apps", "Agents & LLMs", "Experiments"],
        default_category="Experiments",
        swift_category="Mac & iOS apps",
        skip=["*-worktrees"],
        prefixes={"lab/": "Experiments"},
        repos={},
        github_owners=["dan"],
        cache_dir=root / ".cache",
    )
    values.update(overrides)
    return timeline.Config(**values)


class TimelineTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def build(self, visibility, cfg=None, pages=None, previous=None, github=None, source=None):
        cfg = cfg or config(self.root)
        pages = pages or {}
        histories = timeline.collect(cfg, github, source)
        document = timeline.build_document(histories, visibility, cfg, pages, previous)
        timeline.check_public_safety(document, visibility, pages)
        return document

    def test_only_public_repos_are_named(self):
        public = make_repo(self.root, "open", "git@github.com:dan/open.git")
        commit(public, {"a.py": lines(10)})
        private = make_repo(self.root, "secret-thing", "git@github.com:dan/secret-thing.git")
        commit(private, {"a.py": lines(5)}, day="2026-02-02")
        local = make_repo(self.root, "lab/unpushed")
        commit(local, {"a.py": lines(3)}, day="2026-03-02")

        document = self.build({"dan/open": "PUBLIC", "dan/secret-thing": "PRIVATE"})
        named = [p for p in document["projects"] if "name" in p]
        self.assertEqual([p["name"] for p in named], ["open"])
        self.assertEqual(named[0]["url"], "https://github.com/dan/open")
        self.assertEqual(len(document["projects"]), 3)
        self.assertNotIn("secret-thing", timeline.render(document))
        self.assertNotIn("unpushed", timeline.render(document))

    def test_private_src_repo_takes_its_public_twins_name(self):
        repo = make_repo(self.root, "apps/Reco", "https://github.com/dan/Reco-src.git")
        commit(repo, {"Sources/App.swift": lines(20)})
        pages = {"reco": timeline.Page("/projects/reco", "Reco")}
        document = self.build({"dan/reco-src": "PRIVATE", "dan/reco": "PUBLIC"}, pages=pages)
        [project] = document["projects"]
        self.assertEqual(project["name"], "Reco")
        self.assertEqual(project["url"], "https://github.com/dan/Reco")
        self.assertEqual(project["page"], "/projects/reco")

    def test_copies_sharing_a_root_commit_are_one_project(self):
        src = make_repo(self.root, "work/Pace", "https://github.com/dan/Pace-src.git")
        commit(src, {"a.swift": lines(5)}, day="2026-01-05")
        subprocess.run(["git", "clone", "-q", str(src), str(self.root / "public/Pace")], check=True, capture_output=True)
        git(self.root / "public/Pace", "remote", "set-url", "origin", "https://github.com/dan/Pace.git")
        commit(src, {"b.swift": lines(5)}, day="2026-01-20")

        document = self.build({"dan/pace": "PUBLIC", "dan/pace-src": "PRIVATE"})
        [project] = document["projects"]
        self.assertEqual(project["name"], "Pace")
        self.assertEqual(project["commits"], 2)  # the fuller history wins

    def test_clones_of_other_peoples_work_are_left_out(self):
        clone = make_repo(self.root, "someone-else", "https://github.com/other/lib.git")
        for day in ("2025-01-06", "2025-01-13", "2025-01-20"):
            commit(clone, {f"{day}.py": lines(4)}, author="Someone Else", day=day)
        commit(clone, {"patch.py": lines(1)}, day="2025-02-03")
        self.assertEqual(self.build({"other/lib": "PUBLIC"})["projects"], [])

    def test_lockfiles_data_and_generated_code_do_not_count_as_lines(self):
        repo = make_repo(self.root, "lab/thing")
        commit(repo, {
            "src/main.ts": lines(10),
            "package-lock.json": lines(5000),
            "pnpm-lock.yaml": lines(5000),
            "data/rows.csv": lines(5000),
            "Sources/Generated/Client.swift": lines(5000),
            "THIRD_PARTY_NOTICES.md": lines(5000),
            "static/js/lib/moment/moment.js": lines(5000),
            "js/jquery.js": lines(5000),
            "css/bootstrap.min.css": lines(5000),
            "bower_components/x/index.js": lines(5000),
            "static/admin/js/core.js": lines(5000),
            "src/lib/utils.ts": lines(4),
            "README.md": lines(2),
        })
        [project] = self.build({})["projects"]
        self.assertEqual(project["added"], 16)  # src/lib is our own code and still counts

    def test_commits_that_only_touch_vendored_files_do_not_count(self):
        repo = make_repo(self.root, "lab/app")
        commit(repo, {"src/app.js": lines(5)}, day="2014-10-27")
        commit(repo, {"static/js/lib/jquery/jquery.js": lines(9000)}, day="2014-11-17")
        commit(repo, {"package-lock.json": lines(800)}, day="2014-11-24")
        commit(repo, {"data/seed.json": lines(30)}, day="2014-12-01")  # our own data: a commit, no lines
        [project] = self.build({})["projects"]
        self.assertEqual((project["commits"], project["added"]), (2, 5))
        self.assertEqual([w[1] for w in project["weeks"]], [1, 1])

    def test_nested_repos_own_their_paths(self):
        parent = make_repo(self.root, "mono")
        commit(parent, {"README.md": lines(3)})
        child = make_repo(self.root, "mono/App")
        commit(child, {"App.swift": lines(7)}, day="2026-03-02")
        projects = self.build({})["projects"]
        self.assertEqual(sorted(p["added"] for p in projects), [3, 7])

    def test_categories_private_paths_then_public_names_then_prefixes_then_swift(self):
        cfg = config(self.root, repos={"private-agent": "Agents & LLMs", "open-agent": "Agents & LLMs"})
        commit(make_repo(self.root, "private-agent"), {"a.py": lines(1)}, day="2026-01-05")
        commit(make_repo(self.root, "x", "git@github.com:dan/open-agent.git"), {"a.py": lines(1)}, day="2026-01-12")
        commit(make_repo(self.root, "lab/swifty"), {"a.swift": lines(1)}, day="2026-01-19")
        commit(make_repo(self.root, "swifty"), {"a.swift": lines(1)}, day="2026-01-26")
        commit(make_repo(self.root, "misc"), {"a.py": lines(1)}, day="2026-02-02")
        document = self.build({"dan/open-agent": "PUBLIC"}, cfg)
        names = [document["categories"][p["category"]] for p in document["projects"]]
        self.assertEqual(names, ["Agents & LLMs", "Agents & LLMs", "Experiments", "Mac & iOS apps", "Experiments"])

    def test_weeks_are_counted_from_the_first_monday(self):
        repo = make_repo(self.root, "lab/weeks")
        commit(repo, {"a.py": lines(2)}, day="2026-01-07")
        commit(repo, {"b.py": lines(3)}, day="2026-01-08")
        commit(repo, {"c.py": lines(4)}, day="2026-01-21")
        document = self.build({})
        self.assertEqual(document["weekEpoch"], "2026-01-05")
        self.assertEqual(document["projects"][0]["weeks"], [[0, 2, 5, 0], [2, 1, 4, 0]])
        self.assertEqual(document["asOf"], "2026-01-21")

    def test_safety_check_rejects_private_names_and_stray_text(self):
        pid = "0123456789ab"
        document = {"categories": ["Games"], "projects": [{"id": pid, "category": 0, "name": "hidden-game", "first": "2026-01-05"}]}
        with self.assertRaises(SystemExit):
            timeline.check_public_safety(document, {"dan/hidden-game": "PRIVATE"})
        stray = {"categories": ["Games"], "projects": [{"id": pid, "category": 0, "note": "client-x", "first": "2026-01-05"}]}
        with self.assertRaises(SystemExit):
            timeline.check_public_safety(stray, {})
        no_id = {"categories": ["Games"], "projects": [{"id": "secret-name", "category": 0, "first": "2026-01-05"}]}
        with self.assertRaises(SystemExit):
            timeline.check_public_safety(no_id, {})
        ok = {"categories": ["Games"], "projects": [{"id": pid, "category": 0, "name": "open", "url": "https://github.com/dan/open", "first": "2026-01-05"}]}
        timeline.check_public_safety(ok, {"dan/open": "PUBLIC"})
        writeup = {"categories": ["Games"], "projects": [{"id": pid, "category": 0, "name": "Tarn", "page": "/projects/tarn", "first": "2026-01-05"}]}
        timeline.check_public_safety(writeup, {}, {"tarn": timeline.Page("/projects/tarn", "Tarn")})

    def test_render_is_valid_json_with_one_project_per_line(self):
        commit(make_repo(self.root, "lab/a"), {"a.py": lines(1)})
        commit(make_repo(self.root, "lab/b"), {"a.py": lines(1)}, day="2026-02-02")
        text = timeline.render(self.build({}))
        import json
        self.assertEqual(len(json.loads(text)["projects"]), 2)
        self.assertEqual(sum(line.startswith('    {"id"') for line in text.splitlines()), 2)

    def test_worktree_folders_are_skipped(self):
        commit(make_repo(self.root, "app"), {"a.py": lines(1)})
        commit(make_repo(self.root, "app-worktrees/feature"), {"a.py": lines(1)})
        self.assertEqual(len(self.build({})["projects"]), 1)


    def test_private_repo_with_a_write_up_is_named_after_it(self):
        repo = make_repo(self.root, "Tarn", "git@github.com:dan/Tarn.git")
        commit(repo, {"App.swift": lines(4)})
        pages = {"tarn": timeline.Page("/projects/tarn", "Tarn")}
        [project] = self.build({"dan/tarn": "PRIVATE"}, pages=pages)["projects"]
        self.assertEqual((project["name"], project["page"]), ("Tarn", "/projects/tarn"))
        self.assertNotIn("url", project)  # a private repo's link stays out

    def test_github_repos_count_without_a_checkout(self):
        source = self.root / "elsewhere" / "remote-only"
        source.mkdir(parents=True)
        git(source, "init", "-q", "-b", "main")
        commit(source, {"a.py": lines(6)}, day="2026-04-06")
        dev = self.root / "dev"
        dev.mkdir()
        cfg = config(dev, cache_dir=self.root / "cache")
        github = {
            "dan/remote-only": timeline.GitHubRepo("dan/remote-only", "PUBLIC"),
            "dan/a-fork": timeline.GitHubRepo("dan/a-fork", "PUBLIC", fork=True),
            "other/theirs": timeline.GitHubRepo("other/theirs", "PUBLIC"),
        }
        document = self.build({"dan/remote-only": "PUBLIC"}, cfg, github=github, source=lambda slug: str(source))
        [project] = document["projects"]
        self.assertEqual((project["name"], project["added"]), ("remote-only", 6))
        # A second run fetches the cached copy instead of cloning again.
        commit(source, {"b.py": lines(2)}, day="2026-04-13")
        [project] = self.build({"dan/remote-only": "PUBLIC"}, cfg, github=github, source=lambda slug: str(source))["projects"]
        self.assertEqual(project["commits"], 2)

    def test_excluded_repos_are_left_out(self):
        commit(make_repo(self.root, "keep"), {"a.py": lines(1)})
        commit(make_repo(self.root, "bot-data", "git@github.com:dan/bot-data.git"), {"a.py": lines(1)})
        cfg = config(self.root, exclude={"dan/bot-data"})
        self.assertEqual(len(self.build({}, cfg)["projects"]), 1)

    def test_projects_from_earlier_runs_are_kept(self):
        gone = make_repo(self.root, "lab/gone", "git@github.com:dan/gone.git")
        commit(gone, {"a.py": lines(3)}, day="2025-06-02")
        stays = make_repo(self.root, "lab/stays")
        commit(stays, {"a.py": lines(5)}, day="2026-03-02")
        first = json.loads(timeline.render(self.build({"dan/gone": "PUBLIC"})))

        shutil.rmtree(gone)
        commit(stays, {"b.py": lines(1)}, day="2026-03-09")
        second = self.build({"dan/gone": "PUBLIC"}, previous=first)
        self.assertEqual(len(second["projects"]), 2)
        kept = next(p for p in second["projects"] if p.get("name") == "gone")
        self.assertEqual((kept["first"], kept["added"], kept["weeks"][0][0]), ("2025-06-02", 3, 0))
        self.assertEqual(next(p for p in second["projects"] if "name" not in p)["commits"], 2)

        # If the repo goes private, the kept row loses its name and link but keeps its data.
        third = self.build({"dan/gone": "PRIVATE"}, previous=json.loads(timeline.render(second)))
        kept = next(p for p in third["projects"] if p["first"] == "2025-06-02")
        self.assertNotIn("name", kept)
        self.assertNotIn("url", kept)
        self.assertEqual(kept["added"], 3)


if __name__ == "__main__":
    unittest.main()
