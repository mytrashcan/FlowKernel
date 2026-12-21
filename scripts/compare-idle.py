"""Compare idle deployments on a disposable Ubuntu cgroup v2 runner."""
import importlib.util
import json
import os
from pathlib import Path
import platform
import secrets
import subprocess
import time

spec = importlib.util.spec_from_file_location("profiler", Path(__file__).with_name("profile-demo.py"))
profiler = importlib.util.module_from_spec(spec)
spec.loader.exec_module(profiler)

images = {
    "flowkernel": "ghcr.io/mytrashcan/flowkernel:v0.29.0@sha256:ccc7c929a66077661c07d049a3c4aa8de732b63fd188f012cf00d5fcd3d0fdf4",
    "jenkins": "jenkins/jenkins:lts-jdk21@sha256:161ec15b027ea80911256552191034bf2aaede1aa39dd06ca1fef60d9b585be5",
    "server": "woodpeckerci/woodpecker-server:v3.21.0@sha256:54000bd06b022dcac0b8fd987072c43766ed10b7643cf25ad9ff70af51196f08",
    "agent": "woodpeckerci/woodpecker-agent:v3.21.0-alpine@sha256:9beb35360f55122b4a4042f9e2c00894165237d827447f4ad44f1b7c95434aec",
}


def docker(*args):
    return subprocess.check_output(["docker", *args], text=True).strip()


def collect(label, containers):
    groups = []
    for cid in containers:
        pid = docker("inspect", "-f", "{{.State.Pid}}", cid)
        entry = Path("/proc", pid, "cgroup").read_text().strip()
        if not entry.startswith("0::/") or entry == "0::/":
            raise RuntimeError("Expected individual cgroup v2 leaves")
        groups.append(Path("/sys/fs/cgroup") / entry[4:])
    time.sleep(20)
    for n in range(3):
        until = time.monotonic() + 10
        sample = profiler.measure(groups, lambda: time.monotonic() < until)
        print("IDLE", json.dumps(dict(product=label, window=n + 1, **sample)), flush=True)
    for cid in containers:
        assert docker("inspect", "-f", "{{.State.Running}}/{{.RestartCount}}", cid) == "true/0"


def benchmark():
    if os.getenv("RUNNER_ENVIRONMENT") != "github-hosted" or os.getenv("GITHUB_ACTIONS") != "true":
        raise SystemExit("Use an ephemeral GitHub-hosted runner")
    print("HOST", platform.machine(), platform.release(), os.cpu_count(), flush=True)
    for image in images.values():
        docker("pull", image)
    project = "idle-" + secrets.token_hex(5)
    for name in ("DB_ROOT_PASSWORD", "DB_PASSWORD", "WORKER_TOKEN", "MASTER_KEY", "CONSOLE_PASSWORD",
                 "METRICS_TOKEN", "WOODPECKER_AGENT_SECRET", "WOODPECKER_GITHUB_SECRET"):
        os.environ[name] = secrets.token_hex(32)
    os.environ["FLOWKERNEL_IMAGE"] = images["flowkernel"]
    compose = ["compose", "-p", project, "-f", "infra/quickstart/compose.yaml"]
    try:
        docker(*compose, "up", "-d", "--wait", "--wait-timeout", "180")
        collect("FlowKernel", [docker(*compose, "ps", "-q", name) for name in ("app", "db")])
    finally:
        docker(*compose, "down", "-v")

    # No network, no published port, no plugins or build inputs.
    cid = docker("run", "-d", "--network", "none", "-e",
                 "JAVA_OPTS=-Djenkins.install.runSetupWizard=false", images["jenkins"])
    try:
        for _ in range(120):
            if "Jenkins is fully up and running" in docker_logs(cid):
                break
            time.sleep(1)
        else:
            raise RuntimeError("Jenkins did not start")
        info = json.loads(docker("exec", cid, "curl", "-fsS", "http://localhost:8080/computer/api/json"))
        assert len(info["computer"]) == 1 and info["computer"][0]["numExecutors"] == 2
        assert info["computer"][0]["idle"] and not info["computer"][0]["offline"]
        headers = docker("exec", cid, "curl", "-fsSI", "http://localhost:8080/")
        print("JENKINS", next(h for h in headers.splitlines() if h.lower().startswith("x-jenkins:")))
        collect("Jenkins", [cid])
    finally:
        docker("rm", "-fv", cid)

    # Internal network and dummy OAuth configuration. No forge traffic or job execution.
    docker("network", "create", "--internal", project)
    containers = []
    try:
        containers.append(docker("run", "-d", "--network", project, "--network-alias", "server",
                                 "-e", "WOODPECKER_HOST=http://server:8000", "-e", "WOODPECKER_GITHUB=true",
                                 "-e", "WOODPECKER_GITHUB_CLIENT=idle-fixture", "-e", "WOODPECKER_GITHUB_SECRET",
                                 "-e", "WOODPECKER_AGENT_SECRET", images["server"]))
        containers.append(docker("run", "-d", "--network", project, "-e", "WOODPECKER_SERVER=server:9000",
                                 "-e", "WOODPECKER_AGENT_SECRET", "-e", "WOODPECKER_BACKEND=local",
                                 "-e", "WOODPECKER_MAX_WORKFLOWS=2", images["agent"]))
        for _ in range(90):
            log = docker_logs(containers[1])
            if "starting Woodpecker agent" in log and '"parallel workflows":2' in log:
                break
            time.sleep(1)
        else:
            for cid in containers:
                for line in docker_logs(cid).splitlines()[-5:]:
                    try:
                        print(json.loads(line).get("message", "")[:120])
                    except ValueError:
                        pass
            raise RuntimeError("Agent registration failed")
        for cid, role in zip(containers, ("server", "agent")):
            docker("exec", cid, "/bin/woodpecker-" + role, "ping")
        collect("Woodpecker", containers)
    finally:
        if containers:
            docker("rm", "-fv", *containers)
        docker("network", "rm", project)


def docker_logs(cid):
    return subprocess.check_output(["docker", "logs", cid], stderr=subprocess.STDOUT, text=True)


if __name__ == "__main__":
    benchmark()
