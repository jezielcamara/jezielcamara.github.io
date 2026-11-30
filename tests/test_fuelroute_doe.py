import datetime as dt
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("fuelroute_doe", Path(__file__).resolve().parents[1] / "fuelroute-doe.py")
doe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(doe)


class FeedTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.output = Path(folder.name) / "fuel-prices.json"
        self.seed = json.dumps({
            "from": "2026-11-17", "to": "2026-11-23",
            "source": "https://doe.gov.ph/previous-report.pdf",
            "areas": {"Makati City": {"DIESEL": [85, 89, 86.1]}},
        }).encode()
        self.output.write_bytes(self.seed)
        self.link = "https://doe.gov.ph/new-report.pdf"
        self.index = f'<a href="{self.link}">November 24 to 30, 2026</a>'.encode()
        for target, value in (("fetch", self.index), ("philippine_today", dt.date(2026, 11, 25))):
            stub = patch.object(doe, target, return_value=value)
            stub.start()
            self.addCleanup(stub.stop)

    def test_valid_new_report_is_published(self):
        prices = json.loads(self.seed)["areas"]
        with patch.object(doe, "parse_report", return_value=("2026-11-24", "2026-11-30", prices)):
            doe.main(self.output)
        self.assertEqual(json.loads(self.output.read_text())["to"], "2026-11-30")

    def test_malformed_new_report_retains_previous(self):
        with patch.object(doe, "parse_report", side_effect=ValueError("Invalid range")):
            with self.assertRaisesRegex(RuntimeError, "Kept the last verified report"):
                doe.main(self.output)
        self.assertEqual(self.output.read_bytes(), self.seed)

    def test_future_report_does_not_replace_current_report(self):
        with patch.object(doe, "philippine_today", return_value=dt.date(2026, 11, 23)):
            with patch.object(doe, "parse_report", return_value=("2026-11-24", "2026-11-30", {})):
                doe.main(self.output)
        self.assertEqual(self.output.read_bytes(), self.seed)

    def test_wrong_report_period_retains_previous(self):
        with patch.object(doe, "parse_report", return_value=("2026-11-17", "2026-11-23", {})):
            with self.assertRaisesRegex(RuntimeError, "does not match its PDF"):
                doe.main(self.output)
        self.assertEqual(self.output.read_bytes(), self.seed)
