"""Run only from pilot.sh against a fresh, disposable ARM64 installation."""
import hashlib
import http.cookiejar
import json
import os
from pathlib import Path
import secrets
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request

A = '9e4ff54c38c663151ec58de6c61430c39c84f839'  # v0.29.0
B = '6d27d69997989a9958c95fbde2f98f3daa9f8522'  # v0.31.0
API = 'http://127.0.0.1:8787/api/'


def docker(*args):
    return subprocess.check_output(['docker', *args], text=True).strip()


def app(*args):
    return docker('compose', 'exec', '-T', 'app', *args)


class Session:
    def __init__(self, username, password):
        self.client = urllib.request.build_opener(
            urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
        self.csrf = ''
        self.csrf = self.request('session')['csrf']
        form = urllib.parse.urlencode(dict(username=username, password=password)).encode()
        self.request('login', form, 204)
        self.csrf = self.request('session')['csrf']

    def request(self, path, body=None, expected=200):
        headers = {'X-CSRF-TOKEN': self.csrf}
        if isinstance(body, dict):
            headers['Content-Type'] = 'application/json'
            body = json.dumps(body).encode()
        try:
            response = self.client.open(urllib.request.Request(API + path, body, headers), timeout=90)
        except urllib.error.HTTPError as error:
            if error.code == expected:
                error.close()
                return
            raise
        with response:
            assert response.status == expected, (path, response.status)
            if path.endswith('/artifact'):
                return response.read()
            if expected != 204 and path != 'admin/users':
                return json.load(response)


def account(admin, username):
    password = secrets.token_hex(24)
    admin.request('admin/users', dict(username=username, password=password, role='OPERATOR'), 201)
    if username == 'requester':
        admin.request('admin/projects/pilot/requester', {'role': 'OPERATOR'}, 204)
    return Session(username, password)


def build(operator, revision):
    assert operator.request('builds/source?source=pilot')['revision'] == revision
    run = operator.request('builds', dict(source='pilot', revision=revision), 202)['id']
    for _ in range(195):
        row = next(r for r in operator.request('builds?source=pilot') if r['run_id'] == run)
        if row['status'] not in ('QUEUED', 'RUNNING'):
            break
        time.sleep(1)
    assert row['status'] == 'SUCCEEDED', (run, row['status'], row['output'])
    assert row['revision'] == revision
    data = operator.request(f'builds/{run}/artifact')
    assert data[:4] == b'\x7fELF' and int.from_bytes(data[18:20], 'little') == 183
    assert len(data) == row['artifact_size'] and hashlib.sha256(data).hexdigest() == row['sha256']
    wait = docker('compose', 'exec', '-T', 'db', 'psql', '-U', 'flowkernel', '-d', 'flowkernel',
                  '-Atc', f'SELECT round(extract(epoch FROM started_at-available_at)*1000) '
                          f'FROM flowkernel.job_run WHERE id={int(run)}')
    print(f"| {run} | {revision[:10]} | {int(wait)} | {row['elapsed_ms']} | "
          f"{len(data)} | {row['sha256']} |", flush=True)
    return row


def start_probe(digest, hold=False):
    docker('run', '-d', '--name', 'pilot-probe', '--user', '10001:10001',
           '--network', 'container:' + docker('compose', 'ps', '-q', 'app'),
           '-v', f'{Path.cwd()}/.data/target:/pilot:ro',
           '-v', f'{Path.cwd()}/scripts/pilot-health.py:/probe.py:ro',
           '-e', 'BASELINE=' + digest, '-e', f'HOLD_CANDIDATE={int(hold)}',
           'python:3.13-slim', 'python', '/probe.py')
    for _ in range(30):
        if docker('logs', 'pilot-probe') == 'Ready':
            return
        time.sleep(1)
    raise RuntimeError('Probe did not start')


def deploy(operator, admin, row, expected, baseline):
    body = dict(run=row['run_id'], environment='production', sha256=row['sha256'])
    deployment = operator.request('deployments', body, 201)['id']
    path = f'admin/deployments/{deployment}'
    approval = dict(action='approve', sha256=row['sha256'])
    operator.request(path, approval, 403)
    admin.request(path, dict(action='approve', sha256='0' * 64), 409)
    result = admin.request(path, approval)
    assert result['status'] == expected, result
    assert app('sha256sum', '/pilot/worker').split()[0] == baseline
    print('\nDeployment', deployment, expected, 'installed', baseline, flush=True)
    return deployment


def rehearse():
    if os.environ.get('COMPOSE_PROJECT_NAME') not in ('fk-pilot', 'fk-migration') or not __debug__:
        raise RuntimeError('Run via pilot.sh with assertions enabled')
    git = ('git', '-C', '/home/flow/src')
    app(*git, 'branch', 'pilot', A)
    admin = Session('admin', os.environ['CONSOLE_PASSWORD'])
    outsider = account(admin, 'outsider')
    operator = account(admin, 'requester')
    print('| Run | Revision | Queue ms | Execution ms | Bytes | SHA-256 |')
    print('| --- | --- | --- | --- | --- | --- |')
    first = build(operator, A)
    outsider.request(f"builds/{first['run_id']}/artifact", expected=404)
    assert not outsider.request('builds')
    repeat = build(operator, A)
    baseline = first['sha256']
    assert first['run_id'] != repeat['run_id'] and baseline == repeat['sha256']
    app(*git, 'update-ref', 'refs/heads/pilot', B, A)
    candidate = build(operator, B)
    assert candidate['sha256'] != baseline
    start_probe(baseline)
    good = deploy(operator, admin, first, 'SUCCEEDED', baseline)
    bad = deploy(operator, admin, candidate, 'ROLLED_BACK', baseline)
    history = admin.request('deployments?source=pilot')['items']
    assert [item['id'] for item in history] == [bad, good] and history[0]['previous_id'] == good
    assert all(item['requested_by'] == 'requester' and item['decided_by'] == 'admin'
               for item in history)
    assert any(e['action'] == 'DEPLOY ROLLED_BACK' for e in admin.request('admin/audit'))
    probes = docker('logs', 'pilot-probe').splitlines()[1:]
    failed = probes.index('503 ' + candidate['sha256'])
    assert failed > 0 and probes[0] == probes[-1] == '200 ' + baseline, probes
    print('\nVerified project isolation, approval checks, rollback history and A → B → A probes.')
    return operator, [first, repeat, candidate], good, bad


if __name__ == '__main__':
    rehearse()
