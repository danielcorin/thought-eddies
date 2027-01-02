import json
import os
import subprocess
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

CLI = Path(__file__).resolve().parents[2] / "analytics" / "cli" / "analytics"
COVERED = {"visits": {"first": "2027-01-02", "last": "2027-01-09"}, "goatcounter": None}


class Api(BaseHTTPRequestHandler):
    """Answers like the Worker and keeps what it was asked."""

    asked: list = []
    status, answer = 200, {}

    def do_GET(self):
        url = urlsplit(self.path)
        Api.asked.append((url.path, parse_qs(url.query, keep_blank_values=True), self.headers["Authorization"]))
        body = json.dumps(Api.answer).encode()
        self.send_response(Api.status)
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


class CliTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = HTTPServer(("127.0.0.1", 0), Api)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def run_cli(self, *args, status=200, **answer):
        about = {"site": "danielcorin.com", "source": "visits", "from": "2027-01-01", "to": "2027-01-09"}
        Api.asked, Api.status = [], status
        Api.answer = {**about, "path": None, "ref": None, "covered": COVERED, **answer}
        env = {
            **os.environ,
            "ANALYTICS_URL": f"http://127.0.0.1:{self.server.server_port}",
            "ANALYTICS_API_TOKEN": "secret",
        }
        return subprocess.run([str(CLI), *args], capture_output=True, text=True, env=env)

    def test_passes_filters_and_names_the_counter(self):
        pages = [{"path": "/a/", "title": "Way Enough - A", "visits": 3, "flagged": 1}]
        result = self.run_cli(
            "pages", "--path", "https://www.danielcorin.com/a/?x=1", "--ref", "", "--from", "2027-01-01",
            pages=pages, total=5,
        )
        path, query, authorization = Api.asked[0]
        self.assertEqual((path, authorization), ("/api/pages", "Bearer secret"))
        self.assertEqual((query["path"], query["ref"], query["from"]), (["/a/"], [""], ["2027-01-01"]))
        self.assertIn("from this site's counter (began 2027-01-02)", result.stdout)
        self.assertIn("/a/  A\n", result.stdout)
        self.assertIn("4 more; raise --limit", result.stdout)

    def test_trend_shows_both_counters_and_gaps(self):
        points = [{"from": "2027-01-01", "to": "2027-01-01", "visits": None, "goatcounter": 7}]
        result = self.run_cli("trend", unit="day", points=points)
        self.assertEqual(result.stdout.splitlines()[-1].split(), ["-", "7", "2027-01-01"])

    def test_json_is_the_response(self):
        result = self.run_cli("summary", "--json", visits=1, flagged=0, previous=None)
        self.assertEqual(json.loads(result.stdout)["visits"], 1)

    def test_reports_a_refusal(self):
        result = self.run_cli("summary", "--days", "soon", status=400, error="days must be a whole number")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stderr.strip(), "analytics: days must be a whole number (HTTP 400)")
        self.assertNotIn("secret", result.stdout + result.stderr)


if __name__ == "__main__":
    unittest.main()
