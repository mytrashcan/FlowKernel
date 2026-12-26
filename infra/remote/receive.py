#!/usr/bin/env python3
"""Forced SSH command for one operator-owned, directory-mounted deployment slot."""
import argparse
import fcntl
import hashlib
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import tempfile

MAX_BYTES = 64 * 1024 * 1024
HEADER = re.compile(
    r"fk1 ([a-z][a-z0-9_-]{0,63}) ([1-9][0-9]{0,18}) (apply|restore) "
    r"([a-f0-9]{64}) (-|[a-f0-9]{64})"
)


def sync_directory(path):
    fd = os.open(path, os.O_DIRECTORY | os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def replace(path, source, expected, mode):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        scratch = Path(tmp.name)
        try:
            digest = hashlib.sha256()
            while chunk := source.read(65536):
                if tmp.tell() + len(chunk) > MAX_BYTES:
                    raise ValueError("oversize")
                tmp.write(chunk)
                digest.update(chunk)
            if expected and digest.hexdigest() != expected:
                raise ValueError("digest mismatch")
            tmp.flush()
            os.fchmod(tmp.fileno(), mode)
            os.fsync(tmp.fileno())
            os.replace(scratch, path)
            sync_directory(path.parent)
        finally:
            scratch.unlink(missing_ok=True)


def parse(header, slot):
    match = HEADER.fullmatch(header)
    if not match or match[1] != slot:
        raise ValueError("unexpected request")
    return int(match[2]), match[3], match[4], match[5]


def receive(args, header, stream):
    from io import BytesIO
    number, action, sha, prior = parse(header, args.slot)
    path = args.file
    state = args.state
    if not path.is_absolute() or not state.is_absolute() or path.parent == state.parent:
        raise ValueError("separate absolute paths required")
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]*", args.service):
        raise ValueError("invalid service")
    command = ["docker", "restart", "--time", "5", args.service]
    if args.compose:
        if not args.compose.is_absolute():
            raise ValueError("absolute Compose file required")
        command = ["docker", "compose", "-f", str(args.compose), "restart",
                   "--no-deps", "--timeout", "5", args.service]
    with state.with_name(state.name + ".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if state.exists():
            last, phase, candidate, previous = parse(state.read_text(), args.slot)
            if number < last or (number == last and (
                (candidate, previous) != (sha, prior) or
                (phase == "restore" and action == "apply")
            )):
                raise ValueError("stale operation")
        if path.is_symlink():
            raise ValueError("unsafe destination")
        current = "-"
        if path.exists():
            with path.open("rb") as existing:
                current = hashlib.file_digest(existing, "sha256").hexdigest()
        if current != prior and (action != "restore" or current != sha):
            raise ValueError("unexpected current release")
        # Persist the fence first. A delayed apply cannot undo a recovery.
        replace(state, BytesIO(header.encode()), None, 0o600)
        expected = sha if action == "apply" else prior
        if expected == "-":
            if stream.read(1):
                raise ValueError("unexpected payload")
            path.unlink(missing_ok=True)
            sync_directory(path.parent)
        else:
            replace(path, stream, expected, 0o644)
        subprocess.run(command, check=True, timeout=20, stdin=subprocess.DEVNULL,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--slot", required=True)
    parser.add_argument("--file", type=Path, required=True)
    parser.add_argument("--state", type=Path, required=True)
    parser.add_argument("--service", required=True)
    parser.add_argument("--compose", type=Path)
    signal.alarm(45)
    request = os.environ.get("SSH_ORIGINAL_COMMAND", "")
    try:
        receive(parser.parse_args(), request, sys.stdin.buffer)
    except (ValueError, OSError, subprocess.SubprocessError):
        sys.exit("deployment rejected")
    print("ok " + request)
