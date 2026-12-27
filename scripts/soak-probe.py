"""Read-only Linux worker observation for a restricted SSH command."""
import hashlib
import json
import os
from pathlib import Path
import re
import sys


def sample(pid, name, proc=Path('/proc')):
    if pid <= 0 or not re.fullmatch(r'[A-Za-z0-9_-]{1,48}', name):
        raise ValueError('Invalid PID or worker name')
    process = proc / str(pid)

    def started():
        # The command name in parentheses can contain spaces and parentheses.
        return int((process / 'stat').read_text().rsplit(')', 1)[1].split()[19])

    start = started()
    args = (process / 'cmdline').read_bytes().split(b'\0')
    if args[1:] != [b'serve', name.encode(), b'']:
        raise ValueError('PID does not match worker command')
    rss = re.search(r'^VmRSS:\s+(\d+)\s+kB$', (process / 'status').read_text(), re.M)
    if not rss or start != started():
        raise ValueError('Worker unavailable or replaced')
    boot = (proc / 'sys/kernel/random/boot_id').read_text().strip().encode()
    if not re.fullmatch(rb'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}', boot):
        raise ValueError('Invalid boot identity')
    identity = boot + f'/{pid}/{start}'.encode()
    return dict(worker=name, boot=hashlib.sha256(boot).hexdigest(),
                process=hashlib.sha256(identity).hexdigest(), rssKiB=int(rss[1]),
                arch=os.uname().machine)


if __name__ == '__main__':
    pid, name = sys.argv[1:]
    print(json.dumps(sample(int(pid), name)))
