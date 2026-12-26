package main

import (
	"archive/tar"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"go.yaml.in/yaml/v3"
)

const maxArtifact = 64 << 20
const workflowFile = ".flowkernel.yml"

type step struct {
	Secrets []string `yaml:"secrets"`
	ID      string   `yaml:"id"`
	Name    string   `yaml:"name"`
	Run     string   `yaml:"run"`
	Needs   []string `yaml:"needs"`
}

type workflow struct {
	values   secretValues
	cache    *buildCache
	Cache    string `yaml:"cache"`
	Version  int    `yaml:"version"`
	Image    string `yaml:"image"`
	Steps    []step `yaml:"steps"`
	Artifact string `yaml:"artifact"`
}

var imageRef = regexp.MustCompile(`^[a-z0-9][a-z0-9._/:-]*(@sha256:[a-f0-9]{64})?$`)
var safeFile = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9._-]{0,119}$`)

func loadWorkflow(work, allowed string) (workflow, error) {
	var w workflow
	file, err := os.Open(filepath.Join(work, workflowFile))
	if err != nil {
		return w, errors.New("missing .flowkernel.yml in the configured project directory")
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() > 16<<10 {
		return w, errors.New("invalid workflow file (limit 16 KiB)")
	}
	decoder := yaml.NewDecoder(file)
	decoder.KnownFields(true)
	if decoder.Decode(&w) != nil || decoder.Decode(new(any)) != io.EOF || (w.Version != 1 && w.Version != 2) {
		return w, errors.New("expected a single version 1 or 2 workflow with known fields")
	}
	if w.Image != allowed || !imageRef.MatchString(w.Image) || len(w.Image) > 255 {
		return w, errors.New("workflow image does not match the registered image")
	}
	if len(w.Steps) < 1 || len(w.Steps) > 24 {
		return w, errors.New("expected 1 to 24 steps")
	}
	names, err := w.requested()
	if err != nil {
		return w, err
	}
	if w.Cache != "" {
		if _, ok := profiles[w.Cache]; !ok {
			return w, errors.New("expected cache: npm, go, maven, gradle, pip or cargo")
		}
		if len(names) > 0 {
			return w, errors.New("cache cannot be combined with step secrets")
		}
	}
	if err := validateGraph(&w); err != nil {
		return w, err
	}
	var size int
	for _, step := range w.Steps {
		size += len(step.Name) + len(step.Run)
		if strings.TrimSpace(step.Name) == "" || len(step.Name) > 80 || strings.ContainsAny(step.Name, "\r\n\x00") ||
			strings.TrimSpace(step.Run) == "" || strings.ContainsRune(step.Run, 0) || size > 12000 {
			return w, errors.New("invalid workflow step or expanded command length")
		}
	}
	if w.Artifact != "" {
		if len(w.Artifact) > 240 {
			return w, errors.New("artifact path too long")
		}
		for _, part := range strings.Split(w.Artifact, "/") {
			if !safeFile.MatchString(part) {
				return w, errors.New("expected a relative artifact file path")
			}
		}
	}
	return w, nil
}

// The fixed launcher receives step names and scripts as separate arguments. Only
// the container shell interprets project code. Stdout is reserved for the artifact.
const launch = `set -eu
mkdir -p "$HOME" /tmp/work
cd /tmp/work
tar -xf -
artifact=$1
shift
while [ "$#" -gt 0 ]; do
  printf '[step] %s\n' "$1" >&2
  /bin/sh -ec "$2" </dev/null >&2
  shift 2
done
if [ -n "$artifact" ]; then
  if [ ! -f "$artifact" ] || [ -L "$artifact" ]; then
    echo 'Missing or invalid artifact' >&2
    exit 1
  fi
  cat "$artifact"
fi`

func (w workflow) limits(name string) []string {
	args := []string{"run", "--rm", "--pull=never", "--name", name,
		"--label=dev.flowkernel.build=true", "--network=none", "--read-only", "--user=10001:10001",
		"--cap-drop=ALL", "--security-opt=no-new-privileges", "--pids-limit=128",
		"--cpus=1", "--memory=1536m", "--memory-swap=1536m", "--log-driver=none",
		"--tmpfs=/tmp:rw,exec,nosuid,nodev,size=1024m,mode=1777", "--workdir=/tmp",
		"--env=HOME=/tmp/home", "--entrypoint=/bin/sh"}
	for _, v := range profiles[w.Cache].env {
		args = append(args, "--env="+v)
	}
	return args
}

// Let the context report a timeout first. The container timer bounds orphaned builds.
func watchdogSeconds(ctx context.Context) int {
	deadline, ok := ctx.Deadline()
	if !ok {
		return 180
	}
	return max(1, min(1800, int((time.Until(deadline)+time.Second-1)/time.Second)))
}

func (w workflow) args(ctx context.Context, name string) []string {
	args := append(w.limits(name), "--interactive", w.Image,
		"-ec", fmt.Sprintf(`exec timeout -s KILL %d /bin/sh -ec "$@"`, watchdogSeconds(ctx)), "flowkernel", launch, "flowkernel", w.Artifact)
	for _, step := range w.Steps {
		args = append(args, step.Name, step.Run)
	}
	return args
}

type artifactWriter struct {
	output  io.Writer
	written int64
}

func (a *artifactWriter) Write(p []byte) (int, error) {
	if int64(len(p)) > maxArtifact-a.written {
		return 0, errors.New("artifact exceeds 64 MiB")
	}
	n, err := a.output.Write(p)
	a.written += int64(n)
	return n, err
}

func dockerCLI(ctx context.Context, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, "docker", args...)
	cmd.Env = buildEnv()
	for _, key := range []string{"DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG", "DOCKER_TLS_VERIFY", "DOCKER_CERT_PATH", "XDG_RUNTIME_DIR"} {
		if v := os.Getenv(key); v != "" {
			cmd.Env = append(cmd.Env, key+"="+v)
		}
	}
	cmd.WaitDelay = 3 * time.Second
	return cmd
}

func executeDocker(ctx context.Context, work, dest, dir string, w workflow, log io.Writer) error {
	// Stream a validated snapshot instead of exposing a host directory or the Docker socket.
	input, err := os.CreateTemp(filepath.Dir(dest), "input-*.tar")
	if err != nil {
		return err
	}
	defer os.Remove(input.Name())
	defer input.Close()
	archive := tar.NewWriter(input)
	if err = archive.AddFS(os.DirFS(work)); err != nil {
		return err
	}
	if err = archive.Close(); err != nil {
		return err
	}
	if _, err = input.Seek(0, io.SeekStart); err != nil {
		return err
	}
	out, err := os.OpenFile(dest, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	defer out.Close()
	var nonce [12]byte
	if _, err = rand.Read(nonce[:]); err != nil {
		return err
	}
	name := "flowkernel-" + hex.EncodeToString(nonce[:])
	fmt.Fprintln(log, "[docker]", w.Image, name)
	if w.Version == 1 && w.Cache != "" {
		for i := range w.Steps {
			w.Steps[i].ID = fmt.Sprintf("step%d", i+1)
			if i > 0 {
				w.Steps[i].Needs = []string{w.Steps[i-1].ID}
			}
		}
	}
	if w.Version == 2 || w.Cache != "" {
		return executeGraph(ctx, w, name, input, out, dir, log)
	}
	cmd := dockerCLI(ctx, w.args(ctx, name)...)
	output := &artifactWriter{output: out}
	cmd.Stdin = input
	cmd.Stdout = output
	cmd.Stderr = log
	if err = cmd.Start(); err != nil {
		return fmt.Errorf("start Docker: %w", err)
	}
	if err = cmd.Wait(); err != nil {
		// Killing the CLI alone does not stop the daemon's container on cancellation.
		cleanup, cancel := context.WithTimeout(context.Background(), 8*time.Second)
		defer cancel()
		_ = dockerCLI(cleanup, "rm", "--force", name).Run()
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return fmt.Errorf("Docker workflow failed: %w", err)
	}
	if (w.Artifact == "") != (output.written == 0) {
		return errors.New("empty or unexpected artifact")
	}
	if w.Artifact != "" {
		fmt.Fprintln(log, "[artifact]", path.Base(w.Artifact), output.written)
	}
	return nil
}
