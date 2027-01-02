import json
import sqlite3
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

import import_goatcounter as importer  # noqa: E402

SCHEMA = (ROOT / "analytics" / "migrations" / "0001_initial.sql").read_text()
EXPORT = {
    "paths.jsonl": [
        {"id": 1, "path": "/a/", "title": "Dan's page; \"quoted\""},
        {"id": 2, "path": "/gone", "title": "404: Not Found | Thought Eddies"},
        {"id": 3, "path": "click", "title": "A button", "event": True},
    ],
    "refs.jsonl": [
        {"id": 1, "ref": "", "ref_scheme": "o"},
        {"id": 2, "ref": "Google", "ref_scheme": "g"},
        {"id": 3, "ref": "Google", "ref_scheme": "c"},
    ],
    "hit_stats.jsonl": [
        {"hour": "2026-03-05T19:00:00Z", "path_id": 1, "ref_id": 1, "count": 4},
        {"hour": "2026-03-05T19:00:00Z", "path_id": 1, "ref_id": 2, "count": 1},
        {"hour": "2026-03-05T19:00:00Z", "path_id": 1, "ref_id": 3, "count": 2},
        {"hour": "2026-03-06T01:00:00Z", "path_id": 2, "ref_id": 1, "count": 5},
        {"hour": "2026-03-06T01:00:00Z", "path_id": 3, "ref_id": 1, "count": 9},
    ],
}


class ImportTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.file = Path(folder.name) / "export-1.zip"
        with zipfile.ZipFile(self.file, "w") as archive:
            for name, lines in EXPORT.items():
                archive.writestr(f"export/{name}", "\n".join(map(json.dumps, lines)))

    def test_reads_counts_and_leaves_out_events(self):
        rows, events = importer.read_rows(self.file)
        self.assertEqual(events, 9)
        self.assertEqual(
            [(r[1], r[2], r[4], r[5]) for r in rows],
            [("/a/", "", 0, 4), ("/a/", "Google", 0, 3), ("/gone", "", 1, 5)],
        )

    def test_loading_twice_replaces_only_this_site(self):
        rows, _ = importer.read_rows(self.file)
        db = sqlite3.connect(":memory:")
        db.executescript(SCHEMA)
        db.execute("INSERT INTO goatcounter_hits VALUES ('other', 'h', '/', '', '', 0, 7)")
        sql = "\n".join(importer.statements(rows))
        db.executescript(sql)
        db.executescript(sql)
        self.assertEqual(
            db.execute("SELECT site, SUM(count) FROM goatcounter_hits GROUP BY site ORDER BY site").fetchall(),
            [("danielcorin.com", 12), ("other", 7)],
        )
        self.assertEqual(
            db.execute("SELECT DISTINCT title FROM goatcounter_hits WHERE path = '/a/'").fetchall(),
            [("Dan's page; \"quoted\"",)],
        )

    def test_statements_stay_under_the_d1_limit(self):
        rows = [(f"{i:06}", "/p" * 50, "", "é" * 100, 0, 1) for i in range(2000)]
        found = list(importer.statements(rows))
        self.assertGreater(len(found), 3)
        self.assertLess(max(len(s.encode()) for s in found), 100_000)


if __name__ == "__main__":
    unittest.main()
