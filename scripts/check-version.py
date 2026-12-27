"""Verify the application version independently of the Spring parent version."""
import json
import os
import xml.etree.ElementTree as ET
from pathlib import Path

root = Path(__file__).resolve().parent.parent
server = ET.parse(root / "server/pom.xml").findtext("{*}version")
web = json.loads((root / "frontend/package.json").read_text(encoding="utf-8"))["version"]
if not server or server != web:
    raise SystemExit(f"Version mismatch: server={server}, frontend={web}")
lock = json.loads((root / "frontend/package-lock.json").read_text(encoding="utf-8"))
if lock["version"] != server or lock["packages"][""]["version"] != server:
    raise SystemExit("Frontend lockfile version does not match the controller")
jar = f"server-{server}.jar"
archive = f"FlowKernel-{server}-linux-arm64.tar.gz"
directory = f"flowkernel-{server}"
for name, expected in {
    "scripts/dev.ps1": [jar],
    "scripts/verify-sources.mjs": [jar],
    "scripts/recovery.mjs": [jar],
    "scripts/package-arm64.ps1": [jar, archive, directory],
    "infra/arm64/compose.yaml": [f"flowkernel:{server}-arm64"],
    "infra/arm64/DEPLOY.md": [archive, directory],
}.items():
    content = (root / name).read_text(encoding="utf-8")
    for reference in expected:
        if reference not in content:
            raise SystemExit(f"{name} must reference {reference}")
if os.getenv("GITHUB_REF_TYPE") == "tag" and os.getenv("GITHUB_REF_NAME") != f"v{server}":
    raise SystemExit(f"Expected release tag v{server}")
print(f"Controller, console and package references match at {server}")
