"""Restore a trusted FlowKernel backup in a disposable, offline PostgreSQL instance."""
import hashlib
import re
import subprocess
import sys
import tarfile
import time
from pathlib import Path


def digest(stream):
    sha = hashlib.sha256()
    for chunk in iter(lambda: stream.read(1024 * 1024), b''):
        sha.update(chunk)
    return sha.hexdigest()


def check_manifest(root):
    expected = {'database.dump', 'builds.tar.gz'}
    for line in (root / 'SHA256SUMS').read_text().splitlines():
        checksum, name = line.split()
        if name not in expected:
            raise ValueError('Unexpected or duplicate file in SHA256SUMS')
        expected.remove(name)
        with (root / name).open('rb') as stream:
            if digest(stream) != checksum:
                raise ValueError(f'Checksum mismatch for {name}')
    if expected:
        raise ValueError('Incomplete SHA256SUMS')


def check_artifacts(archive, rows):
    expected = {}
    for row in rows:
        run, sha, size, name = row.split('|')
        expected[f'builds/{run}/{name}'] = (int(size), sha)
    seen = set()
    with tarfile.open(archive, 'r|gz') as tar:
        for member in tar:
            name = member.name
            if name not in expected:
                continue
            size, sha = expected[name]
            if name in seen or not member.isfile() or member.size != size:
                raise ValueError(f'Invalid artifact entry for {name}')
            with tar.extractfile(member) as stream:
                if digest(stream) != sha:
                    raise ValueError(f'Artifact checksum mismatch for {name}')
            seen.add(name)
    if expected.keys() - seen:
        raise ValueError('Missing artifact in backup')
    print(f'Verified {len(seen)} retained artifacts')


def docker(*args, **kwargs):
    return subprocess.run(['docker', *args], check=True, stdout=subprocess.PIPE,
                          **kwargs).stdout.decode().strip()


def verify(root):
    check_manifest(root)
    compose = Path(__file__).with_name('compose.yaml').read_text()
    image = next(line.split()[1] for line in compose.splitlines()
                 if line.strip().startswith('image: postgres:'))
    cid = docker('run', '--detach', '--network', 'none', '--cpus', '1',
                 '--memory', '1g', '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', image)
    if not re.fullmatch('[0-9a-f]{64}', cid):
        raise RuntimeError('Invalid temporary container ID')
    try:
        for _ in range(60):
            try:
                docker('exec', cid, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres')
                break
            except subprocess.CalledProcessError:
                time.sleep(1)
        else:
            raise TimeoutError('Temporary PostgreSQL did not start')
        sql = ('exec', cid, 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', '-U')
        docker(*sql, 'postgres', '-c', 'CREATE ROLE flowkernel LOGIN',
               '-c', 'CREATE DATABASE flowkernel OWNER flowkernel')
        with (root / 'database.dump').open('rb') as dump:
            docker('exec', '-i', cid, 'pg_restore', '--single-transaction',
                   '--no-owner', '--no-acl', '-U', 'flowkernel', '-d', 'flowkernel',
                   stdin=dump)
        counts = docker(*sql, 'flowkernel', '-c', """
            SELECT (SELECT count(*) FROM flowkernel.job_run),
                   (SELECT count(*) FROM flowkernel.ci_build)""")
        print('Restored runs|builds:', counts)
        rows = docker(*sql, 'flowkernel', '-c', """
            SELECT run_id, sha256, artifact_size,
                   CASE WHEN artifact_name IS NULL THEN 'flowkernel-worker-linux-arm64'
                        ELSE 'artifact.bin' END
            FROM flowkernel.ci_build
            WHERE sha256 IS NOT NULL AND artifact_expired_at IS NULL""")
        check_artifacts(root / 'builds.tar.gz', rows.splitlines())
    finally:
        docker('rm', '-fv', cid)


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit('Usage: python3 verify-backup.py BACKUP_DIRECTORY')
    verify(Path(sys.argv[1]))
