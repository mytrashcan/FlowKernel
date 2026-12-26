import hashlib
import io
import json
from pathlib import Path
import runpy
import unittest
from tempfile import TemporaryDirectory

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


class Pilot(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / 'installed'
        self.path.write_bytes(b'output')
        self.api = Fixture()
        self.receipt = tool['capture'](self.api, 'web', 'git')
        self.receipt['version'] = 2
        read = self.api.read
        baseline = dict(self.api.row, source_id='pilot', run_id=10)
        candidate = dict(baseline, run_id=12, revision='b'*40,
                         sha256=hashlib.sha256(b'broken').hexdigest())
        self.rows = [baseline, dict(baseline, run_id=11), candidate]
        good = dict(id=7, environment='production', run_id=10, revision='a'*40,
                    status='SUCCEEDED', detail='HEALTHY', requested_by='operator',
                    decided_by='reviewer', sha256=baseline['sha256'])
        self.history = [good, dict(good, id=8, previous_id=7, run_id=12,
                                  revision='b'*40, sha256=candidate['sha256'],
                                  status='ROLLED_BACK', detail='PREVIOUS_HEALTHY')]

        def lookup(path, body=None):
            if path == 'deployments?source=pilot':
                return {'items': self.history}
            if path == 'builds?source=pilot':
                return self.rows
            return read(path, body)
        self.api.read = lookup
        self.api.open = lambda path: io.BytesIO(b'broken' if path == 'builds/12/artifact' else b'output')
        self.receipt['pilot'] = tool['pilot_observation'](self.api, 'pilot', 7, 11, 8, self.path)

    def test_fresh_installed_file_and_account_privacy(self):
        tool['verify'](self.api, self.receipt, installed=self.path)
        self.assertNotIn('operator', json.dumps(self.receipt))
        with self.assertRaises(ValueError):
            tool['verify'](self.api, self.receipt)
        self.path.write_bytes(b'broken')
        with self.assertRaisesRegex(ValueError, 'Installed file'):
            tool['verify'](self.api, self.receipt, installed=self.path)

    def test_reject_unrelated_or_incomplete_evidence(self):
        for record, key, changed in [
            (self.history[1], 'decided_by', 'operator'),
            (self.history[1], 'previous_id', 6),
            (self.history[1], 'status', 'ROLLBACK_FAILED'),
            (self.history[0], 'environment', 'development'),
            (self.history[0], 'sha256', '0'*64),
            (self.rows[1], 'revision', 'c'*40),
            (self.rows[1], 'artifact_expired_at', 'expired'),
            (self.rows[2], 'source_id', 'other'),
        ]:
            with self.subTest(key=key):
                original = record[key]
                record[key] = changed
                with self.assertRaises(ValueError):
                    tool['verify'](self.api, self.receipt, installed=self.path)
                record[key] = original
        self.history.append(dict(self.history[0], id=9))
        with self.assertRaisesRegex(ValueError, 'superseded'):
            tool['verify'](self.api, self.receipt, installed=self.path)


if __name__ == '__main__':
    unittest.main()
