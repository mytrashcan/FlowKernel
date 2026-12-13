"""Exercise backup validation without a Docker daemon."""
import hashlib
import io
import runpy
import tarfile
import tempfile
import unittest
from pathlib import Path

verify = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'infra/arm64/verify-backup.py'))
sha = hashlib.sha256(b'abc').hexdigest()


class BackupTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.archive = self.root / 'builds.tar.gz'

    def test_manifest(self):
        manifest = self.root / 'SHA256SUMS'
        self.archive.write_bytes(b'abc')
        (self.root / 'database.dump').write_bytes(b'abc')
        manifest.write_text(f'{sha}  database.dump\n{sha}  builds.tar.gz\n')
        verify['check_manifest'](self.root)
        self.archive.write_bytes(b'bad')
        with self.assertRaises(ValueError):
            verify['check_manifest'](self.root)
        manifest.write_text(f'{sha}  database.dump\n')
        with self.assertRaises(ValueError):
            verify['check_manifest'](self.root)

    def write_archive(self, *entries):
        with tarfile.open(self.archive, 'w:gz') as tar:
            for name, data in entries:
                info = tarfile.TarInfo('builds/' + name)
                if data is None:
                    info.type = tarfile.SYMTYPE
                    info.linkname = 'log'
                else:
                    info.size = len(data)
                tar.addfile(info, io.BytesIO(data or b''))

    def test_both_formats(self):
        self.write_archive(('1/artifact.bin', b'abc'), ('2/flowkernel-worker-linux-arm64', b'abc'),
                           ('3/log', b'ignored'))
        verify['check_artifacts'](self.archive, [f'1|{sha}|3|artifact.bin',
                                               f'2|{sha}|3|flowkernel-worker-linux-arm64'])

    def test_invalid_entries(self):
        name = '1/artifact.bin'
        for entries in [[], [None], [b'bad'], [b'ab'], [b'abc', b'abc']]:
            with self.subTest(entries=entries), self.assertRaises(ValueError):
                self.write_archive(*[(name, data) for data in entries])
                verify['check_artifacts'](self.archive, [f'1|{sha}|3|artifact.bin'])


if __name__ == '__main__':
    unittest.main()
