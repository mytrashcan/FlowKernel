"""Verify a planned cutover through the loopback console without submitting work."""
import argparse
import getpass
import hashlib
import http.client
import http.cookiejar
import json
import os
from pathlib import Path
import re
import stat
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


def pilot_observation(api, source, good_id, repeat_id, rollback_id, installed):
    source = project(source)
    require(all(type(n) is int and n > 0 for n in (good_id, repeat_id, rollback_id))
            and good_id < rollback_id, 'Invalid pilot IDs')
    history = api.read('deployments?source=' + source)['items']
    builds = api.read('builds?source=' + source)

    def row(items, field, number):
        matches = [r for r in items if r[field] == number]
        require(len(matches) == 1, f'Missing or duplicate pilot record {number}')
        return matches[0]

    good = row(history, 'id', good_id)
    bad = row(history, 'id', rollback_id)
    require(good['environment'] == bad['environment'] == 'production',
            'Expected a disposable production environment')
    require((good['status'], good['detail']) == ('SUCCEEDED', 'HEALTHY')
            and (bad['status'], bad['detail']) == ('ROLLED_BACK', 'PREVIOUS_HEALTHY')
            and bad['previous_id'] == good_id, 'Rollback did not restore the approved baseline')
    require(not any(d['environment'] == 'production' and d['id'] > good_id
                    and d['status'] == 'SUCCEEDED' for d in history),
            'Baseline has been superseded')
    for decision in (good, bad):
        require(decision['requested_by'] and decision['decided_by']
                and decision['requested_by'] != decision['decided_by'],
                'Expected a separate requester and approver')
    require(good['run_id'] < repeat_id < bad['run_id'], 'Expected distinct ordered builds')
    runs = [row(builds, 'run_id', n) for n in (good['run_id'], repeat_id, bad['run_id'])]
    require(all(r['source_id'] == source for r in runs), 'Wrong pilot project')
    baseline, repeat, candidate = [artifact(r) for r in runs]
    for decision, item in ((good, baseline), (bad, candidate)):
        require(all(decision[k] == item[k] for k in ('revision', 'sha256')),
                'Deployment does not match its build')
    require(all(baseline[k] == repeat[k] for k in ('revision', 'sha256', 'artifact_size')),
            'Repeat build differs from baseline')
    require(baseline['revision'] != candidate['revision']
            and baseline['sha256'] != candidate['sha256'], 'Expected a distinct candidate')
    require(installed is not None, 'Provide the current installed file with --installed')
    # O_NONBLOCK avoids waiting on a FIFO before we can inspect its descriptor.
    flags = os.O_RDONLY | getattr(os, 'O_NONBLOCK', 0) | getattr(os, 'O_BINARY', 0)
    fd = os.open(installed, flags | getattr(os, 'O_NOFOLLOW', 0))
    try:
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and os.path.samestat(info, installed.lstat()),
                'Expected a regular installed file without a symlink')
        with os.fdopen(fd, 'rb', closefd=False) as stream:
            require(info.st_size == baseline['artifact_size']
                    and hashlib.file_digest(stream, 'sha256').hexdigest() == baseline['sha256'],
                    'Installed file differs from the approved baseline')
    finally:
        os.close(fd)
    for item in (baseline, repeat, candidate):
        download(api, item)
    return dict(source=source, good=good_id, rollback=rollback_id,
                runs=[baseline, repeat, candidate])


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


def verify(api, receipt, new_run=None, worker=None, installed=None):
    require(isinstance(receipt, dict) and type(receipt.get('version')) is int
            and receipt['version'] == (2 if 'pilot' in receipt else 1)
            and isinstance(receipt.get('retained'), list) and receipt['retained'], 'Invalid receipt')
    if 'pilot' in receipt:
        pilot = receipt['pilot']
        require(isinstance(pilot, dict) and isinstance(pilot.get('runs'), list)
                and len(pilot['runs']) == 3
                and all(isinstance(row, dict) and type(row.get('run_id')) is int
                        for row in pilot['runs']), 'Expected three pilot run records')
    elif installed is not None:
        raise ValueError('No pilot evidence in this receipt')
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
    if 'pilot' in receipt:
        actual = pilot_observation(api, pilot['source'], pilot['good'], pilot['runs'][1]['run_id'],
                                   pilot['rollback'], installed)
        require(actual == pilot, 'Pilot history changed across restore')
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
        command.add_argument('--installed', type=Path)
        if action == 'capture':
            command.add_argument('--source', required=True)
            command.add_argument('--private', required=True)
            command.add_argument('--pilot', nargs=4, metavar=('PROJECT', 'GOOD', 'REPEAT', 'ROLLBACK'))
        elif action == 'prove':
            command.add_argument('--run', type=int, required=True)
            command.add_argument('--worker', required=True)
    args = parser.parse_args()
    api = Console(args.port)
    api.login(args.user, os.environ.get('FK_PASSWORD') or getpass.getpass())
    try:
        if args.action == 'capture':
            receipt = capture(api, args.source, args.private)
            if args.pilot:
                source, good, repeat, rollback = args.pilot
                receipt['pilot'] = pilot_observation(api, source, int(good), int(repeat),
                                                     int(rollback), args.installed)
                receipt['version'] = 2
            else:
                require(args.installed is None, '--installed requires --pilot')
            with os.fdopen(os.open(args.receipt, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'w') as out:
                json.dump(receipt, out)
                out.flush()
                os.fsync(out.fileno())
        else:
            receipt = json.loads(args.receipt.read_text())
            verify(api, receipt, getattr(args, 'run', None), getattr(args, 'worker', None), args.installed)
    finally:
        api.open('logout', b'').close()
    print(f"{args.action}: authenticated Git and {len(receipt['retained'])} retained downloads verified")
    if 'pilot' in receipt:
        print('Pilot verified: repeat build, separate approvals, rollback and installed baseline')
    if args.action == 'prove':
        print(f'New named-worker build {args.run} verified')


def cli():
    try:
        main()
    except http.client.HTTPException:
        sys.exit('Cutover verification failed: incomplete or invalid console response')
    except (OSError, ValueError, KeyError, TypeError, IndexError) as exc:
        sys.exit(f'Cutover verification failed: {exc}')


if __name__ == '__main__':
    cli()
