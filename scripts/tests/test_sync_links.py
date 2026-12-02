import sys
import tempfile
import unittest
from pathlib import Path


sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import sync_links as sync


def item(
    item_id,
    title,
    url,
    created="2026-07-20T12:00:00.000Z",
    updated=None,
    note="",
):
    return {
        "id": item_id,
        "title": title,
        "url": url,
        "createdAt": created,
        "updatedAt": updated or created,
        "tags": ["reading"],
        "note": note,
    }


FIRST = "11111111-1111-4111-8111-111111111111"
SECOND = "22222222-2222-4222-8222-222222222222"


class LinksSyncTests(unittest.TestCase):
    def test_slugify_is_readable_and_bounded(self):
        self.assertEqual(sync.slugify("It's Déjà Vu — Again!"), "its-deja-vu-again")
        self.assertLessEqual(len(sync.slugify("word " * 100)), 80)

    def test_materialize_uses_title_then_domain_for_collisions(self):
        with tempfile.TemporaryDirectory() as temporary_directory:
            output = Path(temporary_directory)
            counts = sync.materialize_items(
                [
                    item(FIRST, "Same title", "https://first.example/post"),
                    item(SECOND, "Same title", "https://second.example/post"),
                ],
                output,
            )

            self.assertEqual(counts["created"], 2)
            self.assertTrue((output / "2026/07/same-title.md").exists())
            self.assertTrue(
                (output / "2026/07/same-title-second-example.md").exists()
            )
            self.assertIn(
                f'itemId: "{FIRST}"', (output / "2026/07/same-title.md").read_text()
            )

    def test_existing_item_updates_without_changing_its_slug(self):
        with tempfile.TemporaryDirectory() as temporary_directory:
            output = Path(temporary_directory)
            sync.materialize_items(
                [item(FIRST, "Original title", "https://example.com/post")], output
            )
            original_path = output / "2026/07/original-title.md"

            counts = sync.materialize_items(
                [
                    item(
                        FIRST,
                        "A completely different title",
                        "https://example.com/post",
                        updated="2026-08-01T09:00:00.000Z",
                        note="Worth revisiting.",
                    )
                ],
                output,
            )

            self.assertEqual(counts["updated"], 1)
            self.assertTrue(original_path.exists())
            self.assertFalse(
                (output / "2026/07/a-completely-different-title.md").exists()
            )
            text = original_path.read_text()
            self.assertIn("Worth revisiting.", text)
            self.assertIn("updatedAt: 2026-08-01T09:00:00+00:00", text)

    def test_unrelated_item_updates_keep_the_post_unchanged(self):
        with tempfile.TemporaryDirectory() as temporary_directory:
            output = Path(temporary_directory)
            sync.materialize_items(
                [item(FIRST, "Title", "https://example.com/post")], output
            )
            path = output / "2026/07/title.md"
            before = path.read_text()

            # Links bumps updatedAt for things the post doesn't show, such as
            # reading progress or fetched page text.
            counts = sync.materialize_items(
                [
                    item(
                        FIRST,
                        "Title",
                        "https://example.com/post",
                        updated="2026-11-21T00:33:01.010Z",
                    )
                ],
                output,
            )

            self.assertEqual(counts["unchanged"], 1)
            self.assertEqual(path.read_text(), before)


if __name__ == "__main__":
    unittest.main()
