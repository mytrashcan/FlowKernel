package main

import (
	"archive/zip"
	"bytes"
	"context"
	"debug/elf"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"flowkernel/worker/rpc"
)

const minimal = "version: 1\nimage: demo:1\nsteps:\n  - name: Verify\n    run: echo passed\n"

func TestWorkflowPolicy(t *testing.T) {
	dir := t.TempDir()
	for _, bad := range []string{"", "unknown: x\n" + minimal, minimal + "---\n" + minimal,
		strings.Replace(minimal, "demo:1", "demo:2", 1), strings.Replace(minimal, "echo passed", "", 1),
		minimal + "artifact: ../outside", minimal + "artifact: /tmp/foo", minimal + "artifact: bad\\file",
		minimal + "steps: []", minimal + "steps: null", minimal + "mounts: [secret]", minimal + strings.Repeat(" ", 16384)} {
		if err := os.WriteFile(filepath.Join(dir, workflowFile), []byte(bad), 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := loadWorkflow(dir, "demo:1"); err == nil {
			t.Fatalf("invalid workflow accepted: %.50s", bad)
		}
	}
	if err := os.WriteFile(filepath.Join(dir, workflowFile), []byte(minimal), 0600); err != nil {
		t.Fatal(err)
	}
	w, err := loadWorkflow(dir, "demo:1")
	if err != nil {
		t.Fatal(err)
	}
	args := w.args(context.Background(), "demo")
	for _, flag := range []string{"--rm", "--pull=never", "--network=none", "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges",
		"--user=10001:10001", "--memory=1536m", "--cpus=1", "--pids-limit=128"} {
		if !slices.Contains(args, flag) {
			t.Fatal("missing " + flag)
		}
	}
	limit := artifactWriter{output: io.Discard, written: maxArtifact}
	if _, err = limit.Write([]byte("x")); err == nil {
		t.Fatal("oversized artifact accepted")
	}
}

func TestMissingDockerFailsClosed(t *testing.T) {
	t.Setenv("PATH", t.TempDir())
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, workflowFile), []byte(minimal), 0600); err != nil {
		t.Fatal(err)
	}
	w, err := loadWorkflow(dir, "demo:1")
	if err != nil {
		t.Fatal(err)
	}
	if err = executeDocker(t.Context(), dir, filepath.Join(t.TempDir(), "out"), t.TempDir(), w, io.Discard); err == nil || !strings.Contains(err.Error(), "start Docker") {
		t.Fatal(err)
	}
}

// Opt in only on a Linux Docker host with the example images preloaded.
func TestDockerProjects(t *testing.T) {
	if os.Getenv("FLOWKERNEL_TEST_DOCKER") != "1" {
		t.Skip("requires Docker")
	}
	t.Setenv("FLOWKERNEL_TOKEN", "not-for-builds")
	for _, tc := range []struct{ project, image, artifact string }{
		{"c", "gcc:14-bookworm", "line-count"},
		{"cpp", "gcc:14-bookworm", "unique-words"},
		{"java", "eclipse-temurin:21-jdk-jammy", "app.jar"},
		{"node", "node:22-bookworm-slim", "index.html"},
		{"python", "python:3.13-slim", ""},
	} {
		t.Run(tc.project, func(t *testing.T) {
			base := t.TempDir()
			t.Setenv("FLOWKERNEL_BUILDS", base)
			repo := filepath.Join(base, ".git-cache", "repo-demo.git")
			if err := os.MkdirAll(repo, 0700); err != nil {
				t.Fatal(err)
			}
			if err := os.CopyFS(repo, os.DirFS(filepath.Join("..", "examples", "ci", tc.project))); err != nil {
				t.Fatal(err)
			}
			git := func(args ...string) string {
				cmd := exec.Command("git", args...)
				cmd.Dir = repo
				out, err := cmd.CombinedOutput()
				if err != nil {
					t.Fatalf("%s: %v", out, err)
				}
				return strings.TrimSpace(string(out))
			}
			git("init", "-qb", "main")
			git("add", ".")
			git("-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-qm", "fixture")
			t.Setenv("FLOWKERNEL_REPO", repo)
			assignment := &rpc.Assignment{Source: "demo", Branch: "main", ModuleDir: ".", Revision: git("rev-parse", "HEAD"), Image: tc.image, Lease: &rpc.Lease{Id: 1}}
			report := &rpc.Report{}
			ctx, cancel := context.WithTimeout(t.Context(), 90*time.Second)
			defer cancel()
			err := buildWorker(ctx, nil, assignment, report)
			log, _ := os.ReadFile(filepath.Join(base, "1", "build.log"))
			if err != nil || report.ArtifactName != tc.artifact || !bytes.Contains(log, []byte("[step] Test")) {
				t.Fatalf("%v %s", err, log)
			}
			file := filepath.Join(base, "1", "artifact.bin")
			if tc.artifact == "" {
				if _, err = os.Stat(file); !errors.Is(err, os.ErrNotExist) || report.Sha256 != "" {
					t.Fatal("unexpected output")
				}
			} else {
				data, err := os.ReadFile(file)
				if err != nil || report.ArtifactSize != int64(len(data)) || len(report.Sha256) != 64 {
					t.Fatal("invalid artifact")
				}
				if tc.project == "node" && string(data) != "<h1>FlowKernel Node</h1>" {
					t.Fatal("invalid HTML")
				}
				if tc.project == "c" || tc.project == "cpp" {
					executable, err := elf.NewFile(bytes.NewReader(data))
					if err != nil || executable.Entry == 0 || (executable.Type != elf.ET_EXEC && executable.Type != elf.ET_DYN) {
						t.Fatal("invalid native executable")
					}
				}
				if tc.project == "java" {
					jar, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
					if err != nil {
						t.Fatal(err)
					}
					if _, err = jar.Open("Main.class"); err != nil {
						t.Fatal(err)
					}
				}
			}
		})
	}
}

func TestDockerBoundaries(t *testing.T) {
	if os.Getenv("FLOWKERNEL_TEST_DOCKER") != "1" {
		t.Skip("requires Docker")
	}
	input := t.TempDir()
	manifest := strings.Replace(minimal, "demo:1", "python:3.13-slim", 1)
	if err := os.WriteFile(filepath.Join(input, workflowFile), []byte(manifest), 0600); err != nil {
		t.Fatal(err)
	}
	w, err := loadWorkflow(input, "python:3.13-slim")
	if err != nil {
		t.Fatal(err)
	}
	w.Steps[0].Run = `test "$(id -u)" = 10001
test ! -e /var/run/docker.sock
test -z "$FLOWKERNEL_TOKEN"
test ! -w /usr
test "$(ls /sys/class/net)" = lo
grep -q '^NoNewPrivs:.*1' /proc/self/status
test "$(cat /sys/fs/cgroup/pids.max)" = 128
test "$(cat /sys/fs/cgroup/memory.max)" = 1610612736`
	var log bytes.Buffer
	run := func(ctx context.Context) error {
		return executeDocker(ctx, input, filepath.Join(t.TempDir(), "out"), t.TempDir(), w, &log)
	}
	if err = run(t.Context()); err != nil {
		t.Fatalf("%v %s", err, log.String())
	}
	w.Steps[0].Run = "exit 9"
	if err = run(t.Context()); err == nil {
		t.Fatal("failed step passed")
	}
	w.Steps[0].Run = "sleep 60"
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	if err = run(ctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatal(err)
	}
	out, err := exec.Command("docker", "ps", "-aq", "--filter", "label=dev.flowkernel.build=true").Output()
	if err != nil || len(out) > 0 {
		t.Fatalf("leaked containers %s: %v", out, err)
	}
}
