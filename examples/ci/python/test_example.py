import unittest


class TestTotal(unittest.TestCase):
    def test_total(self):
        self.assertEqual(sum([17, 25]), 42)
