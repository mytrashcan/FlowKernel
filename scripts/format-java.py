"""Check or apply the pinned Java formatter to hand-written sources."""
import argparse
import hashlib
import subprocess
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
VERSION = "1.37.0"
SHA256 = "834b2a0c38cb774953322a84b5ca3f2f40dd3156650b3cd44d3b744345962f7a"
JAR = ROOT / ".tools" / f"google-java-format-{VERSION}-all-deps.jar"
URL = f"https://repo.maven.apache.org/maven2/com/google/googlejavaformat/google-java-format/{VERSION}/{JAR.name}"


def formatter():
    if not JAR.exists():
        JAR.parent.mkdir(exist_ok=True)
        with urllib.request.urlopen(URL, timeout=60) as response:
            data = response.read()
        if hashlib.sha256(data).hexdigest() != SHA256:
            raise SystemExit("Unexpected formatter download digest")
        JAR.write_bytes(data)
    if hashlib.sha256(JAR.read_bytes()).hexdigest() != SHA256:
        raise SystemExit(f"Bad checksum for {JAR}. Remove the cached file and retry.")
    return JAR


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--write", action="store_true")
    args = parser.parse_args()
    flags = ["--replace"] if args.write else ["--dry-run", "--set-exit-if-changed"]
    paths = sorted((ROOT / "server/src").rglob("*.java"))
    result = subprocess.run(["java", "-jar", formatter(), "--aosp", *flags, *paths])
    raise SystemExit(result.returncode)


if __name__ == "__main__":
    main()
