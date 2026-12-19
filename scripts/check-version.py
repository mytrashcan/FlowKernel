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
if os.getenv("GITHUB_REF_TYPE") == "tag" and os.getenv("GITHUB_REF_NAME") != f"v{server}":
    raise SystemExit(f"Expected release tag v{server}")
print(f"Controller and console versions match at {server}")
