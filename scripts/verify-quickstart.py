"""End-to-end check for an isolated quick-start installation."""
import hashlib
import http.cookiejar
import json
import os
import subprocess
import time
import urllib.parse
import urllib.request

url = 'http://127.0.0.1:' + os.getenv('FLOWKERNEL_PORT', '8787') + '/api/'
client = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
csrf = ''


def api(path, body=None):
    headers = {'X-CSRF-TOKEN': csrf}
    if isinstance(body, dict):
        body = json.dumps(body).encode()
        headers['Content-Type'] = 'application/json'
    return client.open(urllib.request.Request(url + path, body, headers), timeout=90)


def read(path):
    return json.load(api(path))


password = subprocess.check_output(['sh', 'quickstart.sh', 'password'], text=True).strip()
csrf = read('session')['csrf']
login = urllib.parse.urlencode({'username': 'admin', 'password': password}).encode()
assert api('login', login).status == 204
session = read('session')
assert session['role'] == 'ADMIN' and session['environment'] == 'DEMO'
csrf = session['csrf']
phase = os.getenv('MIGRATION_PHASE')
expected_workers = {'alpha', 'beta'}
if phase == 'restore':
    expected_workers.add('edge')
for _ in range(45):
    workers = [w for w in read('workers') if w['online']]
    if {w['name'] for w in workers} == expected_workers:
        break
    time.sleep(1)
assert {w['name'] for w in workers} == expected_workers
revision = read('builds/source')['revision']
if os.getenv('GITHUB_SHA'):
    assert revision == os.environ['GITHUB_SHA']
if phase:
    from pathlib import Path
    receipt = Path('.data/receipt.json')
    if phase == 'source':
        private = {'id': 'private', 'origin': 'https://127.0.0.1:8443/project.git',
                   'branch': 'main', 'module': '.', 'image': 'python:3.13-slim'}
        expected = json.load(api('admin/sources', {
            'source': private, 'username': 'reader', 'token': 'migration-test-only'
        }))['revision']
    else:
        assert phase == 'restore'
        prior = json.loads(receipt.read_text())
        assert prior['commit'] == revision
        expected = prior['private']
        original = api(f"builds/{prior['run']}/artifact").read()
        assert hashlib.sha256(original).hexdigest() == prior['digest']
        assert len(original) == prior['size']
        print('Verified original download on destination', prior['run'], prior['digest'])
    checked = json.load(api('admin/sources/private/check', {'generation': 1}))
    assert checked['revision'] == expected
    print('Verified authenticated Git connection', phase, expected)

submission = {'source': 'flowkernel', 'revision': revision}
if phase == 'restore':
    submission['worker'] = 'edge'
run = json.load(api('builds', submission))['id']
for _ in range(195):
    row = next(r for r in read('builds') if r['run_id'] == run)
    if row['status'] not in ('QUEUED', 'RUNNING'):
        break
    time.sleep(1)
assert row['status'] == 'SUCCEEDED', (row['status'], row['output'])
data = api(f'builds/{run}/artifact').read()
assert data[:4] == b'\x7fELF' and int.from_bytes(data[18:20], 'little') == 183
assert hashlib.sha256(data).hexdigest() == row['sha256'] and len(data) == row['artifact_size']
print('Verified demo', workers[0]['platform'], revision, run, len(data), row['sha256'])
if phase == 'source':
    receipt.write_text(json.dumps({'commit': revision, 'run': run, 'digest': row['sha256'],
                                   'size': len(data), 'private': expected}))
elif phase == 'restore':
    assert run > prior['run']
    assert row['worker_name'] == 'edge' and row['target_worker'] == 'edge'
    print('Verified remote mTLS build through the isolated ARM64 worker', run)
api('logout', b'')
