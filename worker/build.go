package main

import (
	"archive/tar"
	"context"
	"crypto/sha256"
	"debug/elf"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"flowkernel/worker/rpc"
)

const artifact = "flowkernel-worker-linux-arm64"

var (
	revisionPattern = regexp.MustCompile("^[0-9a-f]{40}$")
	sourcePattern   = regexp.MustCompile("^[a-z][a-z0-9_-]{0,39}$")
	modulePattern   = regexp.MustCompile("^[A-Za-z0-9_][A-Za-z0-9_.-]*(/[A-Za-z0-9_][A-Za-z0-9_.-]*)*$")
)

type cappedLog struct {
	file      *os.File
	remaining int
}

func (l *cappedLog) Write(p []byte) (int, error) {
	n := min(len(p), l.remaining)
	if n > 0 {
		if _, err := l.file.Write(p[:n]); err != nil {
			return 0, err
		}
		l.remaining -= n
		if l.remaining == 0 {
			fmt.Fprintln(l.file, "\n[log truncated]")
		}
	}
	return len(p), nil
}

func snapshot(stream io.Reader, dir string) error {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer root.Close()
	r := tar.NewReader(stream)
	var total int64
	for {
		h, err := r.Next()
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
		if h.Typeflag == tar.TypeXGlobalHeader {
			continue
		}
		if !filepath.IsLocal(h.Name) || strings.Contains(h.Name, "\\") {
			return errors.New("invalid archive path")
		}
		switch h.Typeflag {
		case tar.TypeDir:
			if err = root.MkdirAll(h.Name, 0700); err != nil {
				return err
			}
		case tar.TypeReg:
			total += h.Size
			if total > 32<<20 {
				return errors.New("snapshot exceeds 32 MiB")
			}
			mode := os.FileMode(0600)
			if h.Mode&0111 != 0 {
				mode = 0700
			}
			f, err := root.OpenFile(h.Name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, mode)
			if err != nil {
				return err
			}
			_, err = io.Copy(f, r)
			closeErr := f.Close()
			if err != nil {
				return err
			}
			if closeErr != nil {
				return closeErr
			}
		default:
			return errors.New("unsupported archive entry")
		}
	}
}

func buildEnv() []string {
	env := []string{"GOENV=off", "GOTOOLCHAIN=local", "GOPROXY=off", "GOWORK=off", "CGO_ENABLED=0", "GOTELEMETRY=off"}
	for _, key := range []string{"PATH", "SystemRoot", "TEMP", "TMP", "TMPDIR", "HOME", "USERPROFILE", "LOCALAPPDATA", "GOCACHE", "GOPATH"} {
		if value := os.Getenv(key); value != "" {
			env = append(env, key+"="+value)
		}
	}
	return env
}

// The controller already fetched this commit. Workers never resolve a moving branch.
func checkout(a *rpc.Assignment, repo, base string) (string, string, error) {
	if !revisionPattern.MatchString(a.Revision) {
		return "", "", errors.New("invalid commit")
	}
	if a.Source == "" || a.Source == "flowkernel" {
		return repo, a.Revision + ":worker", nil
	}
	if !sourcePattern.MatchString(a.Source) {
		return "", "", errors.New("invalid source")
	}
	tree := a.Revision
	if a.ModuleDir != "." {
		if !modulePattern.MatchString(a.ModuleDir) || strings.Contains(a.ModuleDir, "..") {
			return "", "", errors.New("invalid module directory")
		}
		tree += ":" + a.ModuleDir
	}
	return filepath.Join(base, ".git-cache", "repo-"+a.Source+".git"), tree, nil
}

func buildWorker(ctx context.Context, client rpc.ControlPlaneClient, a *rpc.Assignment, report *rpc.Report) error {
	if a.Remote {
		return remoteBuild(ctx, client, a, report)
	}
	return buildIn(ctx, client, a, report, os.Getenv("FLOWKERNEL_REPO"), os.Getenv("FLOWKERNEL_BUILDS"))
}

func buildIn(ctx context.Context, client rpc.ControlPlaneClient, a *rpc.Assignment, report *rpc.Report, repo, base string) error {
	if (!a.Remote && repo == "") || base == "" {
		return errors.New("build configuration unavailable")
	}
	repo, tree, err := checkout(a, repo, base)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(base, 0700); err != nil {
		return err
	}
	dir := filepath.Join(base, fmt.Sprint(a.Lease.Id))
	if err := os.Mkdir(dir, 0700); err != nil {
		return err
	}
	file, err := os.OpenFile(filepath.Join(dir, "build.log"), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	defer file.Close()
	log := &cappedLog{file, 512 << 10}
	temp, err := os.MkdirTemp(dir, "workspace-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(temp)
	work := filepath.Join(temp, "src")
	if err := os.Mkdir(work, 0700); err != nil {
		return err
	}
	fmt.Fprintln(log, "[checkout]", a.Source, a.Branch, "@", a.Revision)
	if a.Remote {
		if err = receiveSource(ctx, client, a.Lease, temp, work); err != nil {
			return err
		}
	} else if err := extractGitArchive(ctx, repo, tree, work, log); err != nil {
		return err
	}
	dest := filepath.Join(temp, "worker.bin")
	if a.Image != "" {
		w, err := loadWorkflow(work, a.Image)
		if err != nil {
			return err
		}
		if err = w.resolve(ctx, client, a.Lease); err != nil {
			return err
		}
		if err = w.prepareCache(ctx, work, a, log); err != nil {
			return err
		}
		if err = executeDocker(ctx, work, dest, dir, w, log); err != nil {
			return err
		}
		report.Output = "Docker workflow passed"
		if w.cache != nil {
			report.Output += " · cache " + w.cache.result
		}
		if w.Artifact == "" {
			return nil
		}
		report.ArtifactName = filepath.Base(w.Artifact)
	} else {
		if _, err := os.Lstat(filepath.Join(work, workflowFile)); !errors.Is(err, os.ErrNotExist) {
			return errors.New("register a Docker image to run .flowkernel.yml")
		}
		fmt.Fprintln(log, "[host] trusted Go build")
		if err = buildGo(ctx, work, log); err != nil {
			return err
		}
		report.Output = "Go tests passed · linux/arm64"
	}
	return publishArtifact(dest, dir, report, log)
}

// Reap git even when extraction rejects a file before the archive ends.
func extractGitArchive(ctx context.Context, repo, tree, work string, log io.Writer) error {
	git := exec.CommandContext(ctx, "git", "-C", repo, "archive", "--format=tar", tree)
	git.Env = buildEnv()
	git.Stderr = log
	stream, err := git.StdoutPipe()
	if err != nil {
		return err
	}
	if err = git.Start(); err != nil {
		return err
	}
	err = snapshot(stream, work)
	if err != nil {
		_ = git.Process.Kill()
	} else {
		_, err = io.Copy(io.Discard, stream)
	}
	waitErr := git.Wait()
	if err != nil {
		return err
	}
	if waitErr != nil {
		return fmt.Errorf("checkout: %w", waitErr)
	}
	return nil
}

func buildGo(ctx context.Context, work string, log io.Writer) error {
	commands := [][]string{
		{"test", "-mod=readonly", "-count=1", "-v", "./..."},
		{"build", "-mod=readonly", "-trimpath", "-buildvcs=false", "-o", "../worker.bin", "."},
	}
	for _, args := range commands {
		cmd := exec.CommandContext(ctx, "go", args...)
		cmd.Env = buildEnv()
		cmd.Dir = work
		cmd.WaitDelay = 2 * time.Second
		cmd.Stdout = log
		cmd.Stderr = log
		if args[0] == "build" {
			cmd.Env = append(cmd.Env, "GOOS=linux", "GOARCH=arm64")
			fmt.Fprintln(log, "[target] linux/arm64")
		}
		fmt.Fprintln(log, "[go]", strings.Join(args, " "))
		if err := cmd.Run(); err != nil {
			return fmt.Errorf("%s: %w", args[0], err)
		}
	}
	return nil
}

func publishArtifact(path, dir string, report *rpc.Report, log io.Writer) error {
	filename := "artifact.bin"
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	if report.ArtifactName == "" {
		filename = artifact
		binary, err := elf.NewFile(f)
		if err != nil || binary.Machine != elf.EM_AARCH64 || binary.Class != elf.ELFCLASS64 || binary.Type != elf.ET_EXEC {
			f.Close()
			return errors.New("expected a Linux ARM64 executable from a Go main package")
		}
	}
	digest := sha256.New()
	size, err := io.Copy(digest, f)
	f.Close()
	if err != nil {
		return err
	}
	if size == 0 || size > maxArtifact {
		return errors.New("invalid artifact size")
	}
	if err = os.Rename(path, filepath.Join(dir, filename)); err != nil {
		return err
	}
	report.Sha256 = hex.EncodeToString(digest.Sum(nil))
	report.ArtifactSize = size
	fmt.Fprintln(log, "[sha256]", report.Sha256)
	return nil
}

func runBuild(ctx context.Context, client rpc.ControlPlaneClient, a *rpc.Assignment) *rpc.Report {
	start := time.Now()
	runCtx, cancel := context.WithTimeout(ctx, time.Duration(a.TimeoutMs)*time.Millisecond)
	defer cancel()
	result := &rpc.Report{Lease: a.Lease}
	done := make(chan error, 1)
	go func() { done <- buildWorker(runCtx, client, a, result) }()
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	last := time.Now()
	for {
		select {
		case err := <-done:
			result.ElapsedMs = time.Since(start).Milliseconds()
			if err != nil {
				result.ExitCode = 1
				result.Output = err.Error()
				result.TimedOut = errors.Is(runCtx.Err(), context.DeadlineExceeded)
			}
			return result
		case <-ticker.C:
			req, stop := context.WithTimeout(ctx, 700*time.Millisecond)
			ack, err := client.Heartbeat(req, heartbeatLease(a.Lease))
			stop()
			if err == nil && ack.Accepted {
				last = time.Now()
				continue
			}
			if err == nil || time.Since(last) > 6*time.Second {
				cancel()
				<-done
				return nil
			}
		}
	}
}
