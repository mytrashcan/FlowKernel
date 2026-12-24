package main

import (
	"context"
	"crypto/sha256"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"time"
)

type goSetup struct {
	dir     string
	scratch string
	cache   string
	out     io.Writer
}

func (g goSetup) run(ctx context.Context, target bool, args ...string) error {
	cmd := exec.CommandContext(ctx, "go", args...)
	cmd.Dir = g.dir
	cmd.Env = buildEnv()
	if target {
		cmd.Env = append(cmd.Env, "GOOS=linux", "GOARCH=arm64")
	}
	if g.cache != "" {
		cmd.Env = append(cmd.Env, "GOCACHE="+g.cache)
	}
	cmd.WaitDelay = 3 * time.Second
	cmd.Stdout = g.out
	if args[0] == "list" {
		cmd.Stdout = io.Discard
	}
	cmd.Stderr = g.out
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("go %s failed: %w", args[0], err)
	}
	return nil
}

// Run module commands on copies because even go mod verify may update go.sum.
func (g goSetup) modules(ctx context.Context, download bool) error {
	for _, name := range []string{"go.mod", "go.sum"} {
		path := filepath.Join(g.dir, name)
		info, err := os.Lstat(path)
		if name == "go.sum" && !download && os.IsNotExist(err) {
			continue
		}
		if err != nil || !info.Mode().IsRegular() {
			return fmt.Errorf("expected a regular %s", name)
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return fmt.Errorf("cannot read %s: %w", name, err)
		}
		if err := os.WriteFile(filepath.Join(g.scratch, name), data, 0600); err != nil {
			return err
		}
	}
	if download {
		if err := g.download(ctx); err != nil {
			return err
		}
	}
	g.dir = g.scratch
	return g.run(ctx, false, "mod", "verify")
}

func (g goSetup) download(ctx context.Context) error {
	cmd := exec.CommandContext(ctx, "go", "mod", "download")
	cmd.Dir = g.scratch
	cmd.Env = append(buildEnv(), "GOPROXY=https://proxy.golang.org")
	for _, key := range []string{"GOPROXY", "GOPRIVATE", "GONOPROXY", "GONOSUMDB", "GOSUMDB", "SSL_CERT_FILE", "SSL_CERT_DIR"} {
		if v := os.Getenv(key); v != "" {
			cmd.Env = append(cmd.Env, key+"="+v)
		}
	}
	cmd.WaitDelay = 3 * time.Second
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("module download failed: check the approved proxy and go.sum: %w", err)
	}
	return nil
}

func (g goSetup) warm(ctx context.Context, label string) ([32]byte, error) {
	var digest [32]byte
	start := time.Now()
	// Compile test binaries without starting them, including package initializers.
	tests, err := os.MkdirTemp(g.scratch, "tests-")
	if err != nil {
		return digest, err
	}
	if err = g.run(ctx, false, "test", "-c", "-mod=readonly", "-o", tests, "./..."); err != nil {
		return digest, err
	}
	path := filepath.Join(g.scratch, label+".bin")
	if err = g.run(ctx, true, "build", "-mod=readonly", "-trimpath", "-buildvcs=false", "-o", path, "."); err != nil {
		return digest, err
	}
	elapsed := time.Since(start)
	f, err := os.Open(path)
	if err != nil {
		return digest, err
	}
	defer f.Close()
	hash := sha256.New()
	size, err := io.Copy(hash, f)
	if err != nil {
		return digest, err
	}
	copy(digest[:], hash.Sum(nil))
	fmt.Fprintf(g.out, "%s compile_ms=%d bytes=%d sha256=%x\n", label, elapsed.Milliseconds(), size, digest)
	return digest, nil
}

func prepareGo(ctx context.Context, dir, action string, download bool, out io.Writer) error {
	info, err := os.Lstat(filepath.Join(dir, "go.mod"))
	if err != nil || !info.Mode().IsRegular() {
		return fmt.Errorf("expected a regular go.mod in %s", dir)
	}
	scratch, err := os.MkdirTemp("", "flowkernel-prepare-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(scratch)
	g := goSetup{dir: dir, scratch: scratch, out: out}
	if err = g.run(ctx, false, "version"); err != nil {
		return err
	}
	if err = g.run(ctx, false, "env", "-json", "GOMODCACHE", "GOCACHE"); err != nil {
		return err
	}
	if err = g.modules(ctx, download); err != nil {
		return err
	}
	if err = g.run(ctx, false, "list", "-mod=readonly", "-deps", "-test", "./..."); err != nil {
		return err
	}
	if err = g.run(ctx, true, "list", "-mod=readonly", "-deps", "."); err != nil {
		return err
	}
	fmt.Fprintln(out, "Offline dependencies available for host tests and linux/arm64 build")
	if action == "doctor" {
		return nil
	}
	if action == "prepare" {
		_, err = g.warm(ctx, "prepared")
		return err
	}
	g.cache = filepath.Join(scratch, "cache")
	cold, err := g.warm(ctx, "cold")
	if err != nil {
		return err
	}
	warm, err := g.warm(ctx, "warm")
	if err != nil {
		return err
	}
	if cold != warm {
		return fmt.Errorf("cold and warm outputs differ")
	}
	return nil
}
