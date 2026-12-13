"""Sample Linux cgroup v2 counters around a warm, verified quick-start build."""
import json
import os
from pathlib import Path
import platform
import subprocess
import sys
import time


def group(service):
    project = os.getenv('FLOWKERNEL_PROJECT', 'flowkernel-demo')
    ids = subprocess.check_output([
        'docker', 'ps', '-q', '--filter', 'label=com.docker.compose.project=' + project,
        '--filter', 'label=com.docker.compose.service=' + service], text=True).split()
    if len(ids) != 1:
        raise RuntimeError(f'Expected one running {project} {service}')
    pid = subprocess.check_output(['docker', 'inspect', '-f', '{{.State.Pid}}', ids[0]], text=True).strip()
    path = Path('/proc', pid, 'cgroup').read_text().strip()
    if not path.startswith('0::/'):
        raise RuntimeError('Run on the Docker host with unified cgroup v2')
    return Path('/sys/fs/cgroup') / path[4:]


def sample(groups):
    cpu = memory = 0
    for path in groups:
        stats = dict(line.split() for line in (path / 'cpu.stat').read_text().splitlines())
        cpu += int(stats['usage_usec'])
        memory += int((path / 'memory.current').read_text())
    return time.monotonic(), cpu, memory


def measure(groups, running):
    start, cpu, peak = sample(groups)
    count = 1
    while running():
        time.sleep(0.1)
        end, total, memory = sample(groups)
        count += 1
        peak = max(peak, memory)
    if count < 2:
        raise RuntimeError('No measurement interval')
    return dict(seconds=round(end-start, 2), samples=count,
                mean_cores=round((total-cpu)/(end-start)/1e6, 3),
                peak_mib=round(peak/2**20, 1))


if __name__ == '__main__':
    groups = [group('app'), group('db')]
    deadline = time.monotonic() + 10
    idle = measure(groups, lambda: time.monotonic() < deadline)
    with subprocess.Popen([sys.executable, 'scripts/verify-quickstart.py']) as build:
        active = measure(groups, lambda: build.poll() is None)
        if build.wait():
            sys.exit('Build verification failed')
    print('PROFILE', json.dumps(dict(arch=platform.machine(), cpus=os.cpu_count(),
          kernel=platform.release(), idle=idle, build=active)))
