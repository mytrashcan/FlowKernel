"""Carry a production approval across hosts and interrupt its publication."""
from concurrent.futures import ThreadPoolExecutor
import hashlib
from http.client import RemoteDisconnected
import json
import os
from pathlib import Path
import time

from pilot import A, B, Session, app, docker, rehearse, start_probe

RECEIPT = Path('.data/restore/pilot.json')


def capture():
    operator, rows, good, bad = rehearse()
    candidate = rows[-1]
    pending = operator.request('deployments', dict(
        run=candidate['run_id'], environment='production', sha256=candidate['sha256']), 201)['id']
    receipt = dict(good=good, bad=bad, pending=pending,
                   runs=[{k: row[k] for k in ('run_id', 'revision', 'sha256', 'artifact_size')}
                         for row in rows])
    Path('.data/pilot.json').write_text(json.dumps(receipt))
    docker('rm', '-f', 'pilot-probe')
    print(f'\nPending production request {pending} saved for destination approval.')


def check_history(admin, receipt, status):
    items = admin.request('deployments?source=pilot')['items']
    assert [(r['id'], r['status']) for r in items] == [
        (receipt['pending'], status), (receipt['bad'], 'ROLLED_BACK'),
        (receipt['good'], 'SUCCEEDED')], items
    latest = items[0]
    candidate = receipt['runs'][-1]
    assert latest['run_id'] == candidate['run_id'] and latest['sha256'] == candidate['sha256']
    assert latest['requested_by'] == 'requester'
    if status == 'PENDING':
        assert latest['decided_by'] is None
    else:
        assert latest['decided_by'] == 'admin' and latest['previous_id'] == receipt['good']


def verify_runs(admin, receipt):
    runs = receipt['runs']
    assert [r['revision'] for r in runs] == [A, A, B]
    rows = admin.request('builds?source=pilot')
    assert len(rows) == len(runs)
    for expected in runs:
        run = expected['run_id']
        row = next(r for r in rows if r['run_id'] == run)
        assert all(row[k] == value for k, value in expected.items())
        data = admin.request(f'builds/{run}/artifact')
        assert len(data) == expected['artifact_size']
        assert hashlib.sha256(data).hexdigest() == expected['sha256']
    assert app('sha256sum', '/pilot/worker').split()[0] == runs[0]['sha256']


def interrupt(admin, receipt, endpoint, digest):
    check_history(admin, receipt, 'PENDING')
    start_probe(receipt['runs'][0]['sha256'], hold=True)
    controller = docker('compose', 'ps', '-q', 'app')
    with ThreadPoolExecutor(max_workers=1) as pool:
        decision = pool.submit(admin.request, endpoint, dict(action='approve', sha256=digest))
        deadline = time.monotonic() + 10
        while '503 ' + digest not in docker('logs', 'pilot-probe').splitlines():
            if decision.done():
                raise AssertionError(decision.result())
            if time.monotonic() > deadline:
                raise TimeoutError('Candidate never reached the health probe')
            time.sleep(0.1)
        Path('.data/killed-at').write_text(str(int(time.time())))
        docker('kill', '--signal', 'KILL', controller)
        try:
            decision.result()
        except (RemoteDisconnected, ConnectionResetError):
            pass
        else:
            raise AssertionError('Approval completed before the controller stopped')
    docker('rm', '-f', 'pilot-probe')
    state = docker('compose', 'exec', '-T', 'db', 'psql', '-U', 'flowkernel', '-d', 'flowkernel',
                   '-Atc', 'SELECT status FROM flowkernel.deployment WHERE id=' + str(int(receipt['pending'])))
    assert state == 'DEPLOYING', state
    print('Interrupted publication after the probe read the candidate. Database retained DEPLOYING.')


def recover(admin, receipt, endpoint, digest):
    # Startup restored the bytes but could not reach the intentionally absent probe.
    check_history(admin, receipt, 'ROLLBACK_FAILED')
    candidate = receipt['runs'][-1]
    admin.request('deployments', dict(run=candidate['run_id'], environment='production',
                                      sha256=digest), 409)
    baseline = receipt['runs'][0]['sha256']
    start_probe(baseline)
    result = admin.request(endpoint, dict(action='retry', sha256=digest))
    assert result['status'] == 'ROLLED_BACK', result
    check_history(admin, receipt, 'ROLLED_BACK')
    assert '200 ' + baseline in docker('logs', 'pilot-probe').splitlines()
    assert app('sha256sum', '/pilot/worker').split()[0] == baseline
    admin.request(endpoint, dict(action='retry', sha256=digest), 409)
    docker('rm', '-f', 'pilot-probe')
    print(f"Recovered deployment {receipt['pending']} to {receipt['good']}. "
          f"All three downloads verified. Installed SHA-256 `{baseline}`.")


def main():
    if not __debug__ or os.getenv('COMPOSE_PROJECT_NAME') != 'fk-migration':
        raise RuntimeError('Run through migration.sh with assertions enabled')
    phase = os.environ['MIGRATION_PHASE']
    if phase == 'source':
        return capture()
    receipt = json.loads(RECEIPT.read_text())
    app('git', '-C', '/home/flow/src', 'branch', 'pilot', B)
    admin = Session('admin', os.environ['CONSOLE_PASSWORD'])
    verify_runs(admin, receipt)
    action = {'restore': interrupt, 'restart': recover}[phase]
    action(admin, receipt, f"admin/deployments/{receipt['pending']}", receipt['runs'][-1]['sha256'])


if __name__ == '__main__':
    main()
