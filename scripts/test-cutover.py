import contextlib
import hashlib
import http.client
import os
import sys
from unittest.mock import patch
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
        self.api.open = lambda path, body=None: io.BytesIO(b'broken' if path == 'builds/12/artifact' else b'output')
        self.receipt['pilot'] = tool['pilot_observation'](self.api, 'pilot', 7, 11, 8, self.path)

    def cli(self, action, *args):
        argv = ['check-cutover.py', action, str(self.path.parent / 'receipt.json'), *args]
        self.api.login = lambda user, password: None
        output = io.StringIO()
        with patch.object(sys, 'argv', argv), patch.dict(os.environ, FK_PASSWORD='test'), \
                patch.dict(tool['main'].__globals__, Console=lambda port: self.api), \
                contextlib.redirect_stdout(output):
            tool['cli']()
        return output.getvalue()

    def test_cli_round_trip(self):
        installed = ['--installed', str(self.path)]
        options = ['--source', 'web', '--private', 'git']
        with self.assertRaisesRegex(SystemExit, '--installed requires --pilot'):
            self.cli('capture', *options, *installed)
        self.cli('capture', *options, '--pilot', 'pilot', '7', '11', '8', *installed)
        file = self.path.parent / 'receipt.json'
        self.assertEqual(json.loads(file.read_text()), self.receipt)
        self.assertIn('Pilot verified', self.cli('check', *installed))
        self.api.row['run_id'] = 4
        self.assertIn('build 4 verified', self.cli('prove', '--worker', 'edge', '--run', '4', *installed))
        file.unlink()
        self.cli('capture', *options)
        self.assertEqual(json.loads(file.read_text())['version'], 1)
        with self.assertRaisesRegex(SystemExit, 'No pilot evidence'):
            self.cli('check', *installed)
        self.assertIn('retained downloads verified', self.cli('check'))

    def test_cli_malformed_receipt_and_incomplete_response(self):
        file = self.path.parent / 'receipt.json'
        for runs in (None, [], [{}], [None] * 3, self.receipt['pilot']['runs'][:2]):
            bad = dict(self.receipt, pilot=dict(self.receipt['pilot'], runs=runs))
            file.write_text(json.dumps(bad))
            with self.assertRaisesRegex(SystemExit, '^Cutover verification failed: Expected three'):
                self.cli('check')
        file.write_text(json.dumps(self.receipt))
        with patch.object(self.api, 'read', side_effect=http.client.IncompleteRead(b'partial')):
            with self.assertRaisesRegex(SystemExit, '^Cutover verification failed: incomplete'):
                self.cli('check', '--installed', str(self.path))

    @unittest.skipUnless(hasattr(os, 'O_NOFOLLOW'), 'Requires POSIX descriptor flags')
    def test_reject_link_and_non_regular_descriptor(self):
        link = self.path.with_name('link')
        link.symlink_to(self.path)
        with self.assertRaises(OSError):
            tool['verify'](self.api, self.receipt, installed=link)
        with self.assertRaisesRegex(ValueError, 'regular installed file'):
            tool['verify'](self.api, self.receipt, installed=self.path.parent)

    def test_reject_path_replaced_after_open(self):
        replacement = self.path.with_name('replacement')
        replacement.write_bytes(self.path.read_bytes())
        # Simulate a path swap even on systems that lock open files.
        with patch.object(Path, 'lstat', return_value=replacement.stat()), patch.object(hashlib, 'file_digest') as digest:
            with self.assertRaisesRegex(ValueError, 'regular installed file'):
                tool['verify'](self.api, self.receipt, installed=self.path)
            digest.assert_not_called()

    def test_hash_uses_checked_descriptor(self):
        file_digest = hashlib.file_digest

        def hash_checked(stream, algorithm):
            self.assertEqual(stream.fileno(), checked.call_args.args[0])
            return file_digest(stream, algorithm)

        with patch.object(os, 'fstat', wraps=os.fstat) as checked, patch.object(hashlib, 'file_digest', side_effect=hash_checked) as digest:
            tool['verify'](self.api, self.receipt, installed=self.path)
            digest.assert_called_once()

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
