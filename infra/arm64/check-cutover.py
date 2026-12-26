"""Verify a planned cutover through the loopback console without submitting work."""
import argparse
import getpass
import hashlib
import http.cookiejar
import json
import os
from pathlib import Path
import re
import sys
import urllib.parse
import urllib.request


def require(condition, message):
    if not condition:
        raise ValueError(message)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


class Console:
    def __init__(self, port):
        require(1 <= port <= 65535, 'Invalid port')
        self.base = f'http://127.0.0.1:{port}/api/'
        self.client = urllib.request.build_opener(
            urllib.request.ProxyHandler({}), NoRedirect(),
            urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
        self.csrf = ''

    def open(self, path, body=None):
        headers = {'X-CSRF-TOKEN': self.csrf}
        if isinstance(body, dict):
            body = json.dumps(body).encode()
            headers['Content-Type'] = 'application/json'
        return self.client.open(urllib.request.Request(self.base + path, body, headers), timeout=90)

    def read(self, path, body=None):
        with self.open(path, body) as response:
            return json.load(response)

    def login(self, username, password):
        self.csrf = self.read('session')['csrf']
        form = urllib.parse.urlencode(dict(username=username, password=password)).encode()
        with self.open('login', form) as response:
            require(response.status == 204, 'Login failed')
        session = self.read('session')
        self.csrf = session['csrf']
        require(session['username'] == username and session['role'] == 'ADMIN', 'Admin required')


def project(value):
    require(isinstance(value, str) and re.fullmatch('[a-z][a-z0-9_-]{0,39}', value),
            'Invalid project ID')
    return value


def observation(api, source, private):
    source, private = project(source), project(private)
    entries = api.read('admin/sources')['items']
    entry = next((r for r in entries if r['source']['id'] == private), None)
    require(entry and entry['enabled'] and entry['allowed'] and entry['authenticated'],
            'Expected an enabled, allowed project with stored Git credentials')
    checked = api.read(f'admin/sources/{private}/check', {'generation': entry['generation']})
    head = api.read('builds/source?source=' + source)['revision']
    for commit in [head, checked['revision']]:
        require(re.fullmatch('[0-9a-f]{40}', commit), 'Invalid commit')
    return dict(source=source, revision=head, private=private, generation=entry['generation'],
                private_revision=checked['revision'])


def artifact(row):
    require(row['status'] == 'SUCCEEDED' and not row['artifact_expired_at'],
            'Expected successful, retained output')
    return {key: row[key] for key in ('run_id', 'artifact_size', 'sha256', 'revision')}


def download(api, item):
    run, size = item['run_id'], item['artifact_size']
    require(type(run) is int and run > 0 and type(size) is int and 0 < size <= 64 * 2**20,
            'Invalid artifact metadata')
    digest = hashlib.sha256()
    count = 0
    with api.open(f'builds/{run}/artifact') as stream:
        while block := stream.read(65536):
            count += len(block)
            require(count <= size, f'Oversized download for run {run}')
            digest.update(block)
    require(count == size and digest.hexdigest() == item['sha256'],
            f'Download mismatch for run {run}')


def capture(api, source, private):
    snapshot = observation(api, source, private)
    rows = api.read('builds?source=' + source)
    require(all(row['status'] not in ('QUEUED', 'RUNNING') for row in rows),
            'Drain this project before capture')
    retained = [artifact(row) for row in rows if row['sha256'] and not row['artifact_expired_at']]
    require(retained, 'No retained artifacts in recent history')
    for item in retained:
        download(api, item)
    return dict(version=1, snapshot=snapshot, retained=retained,
                latest=max(row['run_id'] for row in rows))


def verify(api, receipt, new_run=None, worker=None):
    require(receipt['version'] == 1 and receipt['retained'], 'Invalid receipt')
    expected = receipt['snapshot']
    source = expected['source']
    require(observation(api, source, expected['private']) == expected,
            'Project generation or commit changed')
    seen = set()
    for item in receipt['retained']:
        require(item['run_id'] <= receipt['latest'] and item['run_id'] not in seen,
                'Invalid retained run ID')
        download(api, item)
        seen.add(item['run_id'])
    if new_run is None:
        return
    require(new_run > receipt['latest'], 'Expected a new run after capture')
    rows = api.read('builds?source=' + source)
    row = next((r for r in rows if r['run_id'] == new_run), None)
    require(row and row['source_id'] == source and row['revision'] == expected['revision'],
            'New build missing or different commit')
    require(worker and row['worker_name'] == row['target_worker'] == worker,
            'New build did not run on the named target')
    download(api, artifact(row))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=8787)
    parser.add_argument('--user', default='admin')
    actions = parser.add_subparsers(dest='action', required=True)
    for action in ('capture', 'check', 'prove'):
        command = actions.add_parser(action)
        command.add_argument('receipt', type=Path)
        if action == 'capture':
            command.add_argument('--source', required=True)
            command.add_argument('--private', required=True)
        elif action == 'prove':
            command.add_argument('--run', type=int, required=True)
            command.add_argument('--worker', required=True)
    args = parser.parse_args()
    api = Console(args.port)
    api.login(args.user, os.environ.get('FK_PASSWORD') or getpass.getpass())
    try:
        if args.action == 'capture':
            receipt = capture(api, args.source, args.private)
            with os.fdopen(os.open(args.receipt, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'w') as out:
                json.dump(receipt, out)
                out.flush()
                os.fsync(out.fileno())
        else:
            receipt = json.loads(args.receipt.read_text())
            verify(api, receipt, getattr(args, 'run', None), getattr(args, 'worker', None))
    finally:
        api.open('logout', b'').close()
    print(f"{args.action}: authenticated Git and {len(receipt['retained'])} retained downloads verified")
    if args.action == 'prove':
        print(f'New named-worker build {args.run} verified')


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, KeyError, TypeError) as exc:
        sys.exit(f'Cutover verification failed: {exc}')
