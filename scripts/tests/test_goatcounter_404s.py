import sys
import unittest
from pathlib import Path


sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import goatcounter_404s as report


LIVE = [
    "/",
    "/posts/2023/clean-python-setup/",
    "/posts/2013/2013-07-05-qc/",
    "/til/python/uv-scripts/",
    "/til/rust/uv-scripts/",
    "/breadcrumbs/2026/scroll-lag/",
    "/logs/2026/11/04/",
    "/logs/2025/11/16/",
]


def suggest(path):
    return report.suggest(path, LIVE, set(LIVE))


class NormalizeTests(unittest.TestCase):
    def test_cleans_case_encoding_punctuation_and_html(self):
        self.assertEqual(report.normalize("/Posts/2023/Clean%2DPython-Setup)."), "/posts/2023/clean-python-setup/")
        self.assertEqual(report.normalize("/code/qc.html"), "/code/qc/")
        self.assertEqual(report.normalize("/a/index.html"), "/a/")
        self.assertEqual(report.normalize("/"), "/")
        self.assertEqual(report.normalize("/%20tags/sed"), "/tags/sed/")


class SuggestTests(unittest.TestCase):
    def test_cleaned_up_path_is_the_only_suggestion(self):
        [only] = suggest("/posts/2023/Clean-Python-Setup).")
        self.assertEqual(only.url, "/posts/2023/clean-python-setup/")

    def test_missing_year_matches_by_slug(self):
        self.assertEqual(
            [s.url for s in suggest("/posts/clean-python-setup")], ["/posts/2023/clean-python-setup/"]
        )

    def test_date_prefix_is_ignored_when_matching_slugs(self):
        self.assertIn("/posts/2013/2013-07-05-qc/", [s.url for s in suggest("/posts/qc")])

    def test_same_section_ranks_first_and_ambiguity_is_kept(self):
        urls = [s.url for s in suggest("/til/uv-scripts")]
        self.assertEqual(sorted(urls), ["/til/python/uv-scripts/", "/til/rust/uv-scripts/"])

    def test_typo_is_a_similar_slug(self):
        [s] = suggest("/posts/clean-pyhton-setup")
        self.assertTrue(s.reason.startswith("similar slug"))

    def test_unpadded_day_finds_padded_log(self):
        [only] = suggest("/logs/2026/11/4")
        self.assertEqual(only.url, "/logs/2026/11/04/")

    def test_bare_number_matches_nothing_else(self):
        self.assertEqual(suggest("/logs/2026/12/16"), [])
        self.assertEqual(suggest("/logs/page/16"), [])

    def test_exists_covers_pages_missing_from_sitemap(self):
        [only] = report.suggest("/%20tags/sed", LIVE, set(LIVE), exists=lambda p: p == "/tags/sed/")
        self.assertEqual(only.url, "/tags/sed/")

    def test_nothing_for_unrelated_path(self):
        self.assertEqual(suggest("/nothing-like-it-here"), [])


class SourceFileTests(unittest.TestCase):
    def test_finds_post_file(self):
        source, note = report.source_file("/posts/2023/clean-python-setup/")
        self.assertEqual(source, "src/content/posts/2023/clean-python-setup.md")
        self.assertIsNone(note)

    def test_collection_without_alias_route_gets_a_note(self):
        source, note = report.source_file("/breadcrumbs/2026/scroll-lag/")
        self.assertIsNone(source)
        self.assertIn("don't support aliases", note)


class PatternTests(unittest.TestCase):
    def test_groups_shapes_with_three_or_more_paths(self):
        rows = [report.NotFound(f"/logs/2026/11/{d}", 2, 404) for d in (1, 2, 3)]
        rows.append(report.NotFound("/contact", 1, 404))
        [shape] = report.patterns(rows)
        self.assertEqual((shape["shape"], shape["paths"], shape["visitors"]), ("/logs/N/N/N/", 3, 6))


class ProbeTests(unittest.TestCase):
    def test_scanner_paths(self):
        for path in ["/wp-login.php", "/.env", "/xmlrpc.php", "/.git/config"]:
            self.assertTrue(report.PROBE.search(path), path)
        self.assertFalse(report.PROBE.search("/posts/2023/clean-python-setup"))


if __name__ == "__main__":
    unittest.main()
