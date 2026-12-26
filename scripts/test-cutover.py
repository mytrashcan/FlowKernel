import hashlib
import io
import json
from pathlib import Path
import runpy
import unittest

tool = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'infra/arm64/check-cutover.py'))


class Fixture:
    def __init__(self):
        self.data = b'output'
        self.private = dict(source=dict(id='git', origin='private-address'), enabled=True,
                            authenticated=True, generation=2, allowed=True)
        self.row = dict(source_id='web', revision='a'*40, status='SUCCEEDED', run_id=3,
                        sha256=hashlib.sha256(self.data).hexdigest(), artifact_size=len(self.data),
                        worker_name='edge', target_worker='edge', artifact_expired_at=None)

    def read(self, path, body=None):
        return {'admin/sources': {'items': [self.private]},
                'admin/sources/git/check': {'revision': 'b'*40},
                'builds/source?source=web': {'revision': 'a'*40},
                'builds?source=web': [self.row]}[path]

    def open(self, path):
        return io.BytesIO(self.data)


class Cutover(unittest.TestCase):
    def setUp(self):
        self.api = Fixture()
        self.receipt = tool['capture'](self.api, 'web', 'git')
        self.api.row['run_id'] = 4

    def test_proof_and_privacy(self):
        self.assertNotIn('private-address', json.dumps(self.receipt))
        tool['verify'](self.api, self.receipt)
        tool['verify'](self.api, self.receipt, 4, 'edge')

    def test_require_new_build_on_exact_worker_and_commit(self):
        for run, worker in [(3, 'edge'), (4, 'wrong'), (5, 'edge')]:
            with self.assertRaises(ValueError):
                tool['verify'](self.api, self.receipt, run, worker)
        for field, value in [('target_worker', None), ('revision', 'b'*40),
                             ('status', 'RUNNING'), ('sha256', 'f'*64)]:
            original = self.api.row[field]
            self.api.row[field] = value
            with self.assertRaises(ValueError):
                tool['verify'](self.api, self.receipt, 4, 'edge')
            self.api.row[field] = original

    def test_reject_changed_credentials_and_damaged_files(self):
        for field, value in [('authenticated', False), ('generation', 3), ('enabled', False)]:
            self.api = Fixture()
            self.api.private[field] = value
            with self.assertRaises(ValueError):
                tool['verify'](self.api, self.receipt)
        self.api = Fixture()
        for data in [b'outpu', b'output!', b'Output']:
            self.api.data = data
            with self.assertRaises(ValueError):
                tool['verify'](self.api, self.receipt)


if __name__ == '__main__':
    unittest.main()
