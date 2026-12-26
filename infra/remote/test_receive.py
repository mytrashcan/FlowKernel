import hashlib
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from receive import receive


class ReceiverTest(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        (root / "public").mkdir()
        self.file = root / "public" / "release"
        self.args = SimpleNamespace(slot="web", file=self.file, state=root / "state",
                                    service="web", compose=None)
        self.a = hashlib.sha256(b"a").hexdigest()
        self.b = hashlib.sha256(b"b").hexdigest()
        mock = patch("receive.subprocess.run")
        self.restart = mock.start()
        self.addCleanup(mock.stop)

    def send(self, header, data=b""):
        receive(self.args, "fk1 web " + header, BytesIO(data))

    def test_fence_survives_rollback_and_lost_ack(self):
        self.send(f"1 apply {self.a} -", b"a")
        self.send(f"2 apply {self.b} {self.a}", b"b")
        for _ in range(2):
            self.send(f"2 restore {self.b} {self.a}", b"a")
        with self.assertRaises(ValueError):
            self.send(f"2 apply {self.b} {self.a}", b"b")
        with self.assertRaises(ValueError):
            self.send(f"1 restore {self.a} -")
        self.assertEqual(self.file.read_bytes(), b"a")
        self.assertEqual(self.restart.call_count, 4)

    def test_cleanup_first_release_and_reject_tampering(self):
        self.send(f"1 apply {self.a} -", b"a")
        self.send(f"1 restore {self.a} -")
        self.assertFalse(self.file.exists())
        with self.assertRaises(ValueError):
            self.send(f"2 apply {self.a} -", b"untrusted")
        self.assertFalse(self.file.exists())
        self.file.write_bytes(b"external")
        with self.assertRaises(ValueError):
            self.send(f"2 restore {self.a} -")
        self.assertEqual(self.file.read_bytes(), b"external")

    def test_slot_and_format_are_fixed(self):
        for command in [f"fk1 other 1 apply {self.a} -", f"fk1 web 1 apply {self.a} - extra", ""]:
            with self.assertRaises(ValueError):
                receive(self.args, command, BytesIO(b"a"))
        self.restart.assert_not_called()


if __name__ == "__main__":
    unittest.main()
