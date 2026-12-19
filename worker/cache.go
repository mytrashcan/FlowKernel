package main

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"flowkernel/worker/rpc"
)

type cacheProfile struct {
	env    []string
	inputs []string
}

var profiles = map[string]cacheProfile{
	"npm":    {[]string{"npm_config_cache=/tmp/fk-cache/npm"}, []string{"package.json", "package-lock.json", "npm-shrinkwrap.json", ".npmrc"}},
	"go":     {[]string{"GOMODCACHE=/tmp/fk-cache/mod", "GOCACHE=/tmp/fk-cache/build"}, []string{"go.mod", "go.sum", "go.work", "go.work.sum"}},
	"maven":  {[]string{"MAVEN_OPTS=-Dmaven.repo.local=/tmp/fk-cache/repository"}, []string{"pom.xml", "maven.config", "extensions.xml"}},
	"gradle": {[]string{"GRADLE_USER_HOME=/tmp/fk-cache/gradle"}, []string{"build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts", "gradle.properties", "gradle.lockfile", "libs.versions.toml", "gradle-wrapper.properties"}},
	"cargo":  {[]string{"CARGO_HOME=/tmp/fk-cache/cargo"}, []string{"Cargo.toml", "Cargo.lock", "config.toml"}},
}
var imageDigest = regexp.MustCompile("^sha256:[a-f0-9]{64}$")

type buildCache struct {
	slot   cacheSlot
	image  string
	result string
}

func cacheKey(work string, a *rpc.Assignment, profile, image string) ([32]byte, error) {
	hash := sha256.New()
	fmt.Fprintf(hash, "v1:%q:%q:%q:%q:%q:%q", a.Source, a.Branch, a.ModuleDir, a.Image, profile, image)
	inputs := map[string]bool{workflowFile: true}
	for _, name := range profiles[profile].inputs {
		inputs[name] = true
	}
	err := fs.WalkDir(os.DirFS(work), ".", func(name string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() || !inputs[d.Name()] {
			return nil
		}
		data, err := os.ReadFile(filepath.Join(work, name))
		if err != nil {
			return err
		}
		fmt.Fprintf(hash, "%q:%x", name, sha256.Sum256(data))
		return nil
	})
	return [32]byte(hash.Sum(nil)), err
}

func (w *workflow) prepareCache(ctx context.Context, work string, a *rpc.Assignment, log io.Writer) error {
	if w.Cache == "" {
		return nil
	}
	root := os.Getenv("FLOWKERNEL_CACHE_DIR")
	if root == "" {
		fmt.Fprintln(log, "[cache] disabled on worker")
		return nil
	}
	if !filepath.IsAbs(root) {
		return errors.New("FLOWKERNEL_CACHE_DIR must be absolute")
	}
	raw, err := dockerCLI(ctx, "image", "inspect", "--format", "{{.Id}}", w.Image).Output()
	id := strings.TrimSpace(string(raw))
	if err != nil || !imageDigest.MatchString(id) {
		return errors.New("cannot identify local cache image")
	}
	key, err := cacheKey(work, a, w.Cache, id)
	if err != nil {
		return err
	}
	w.cache = &buildCache{slot: cacheSlot{root, key}, image: id}
	return nil
}

func (c *buildCache) restore(ctx context.Context, name string, log io.Writer) error {
	cmd := dockerCLI(ctx, "exec", "-i", name, "/bin/sh", "-ec", "mkdir /tmp/fk-cache")
	c.result = "miss"
	if f := c.slot.open(); f != nil {
		defer f.Close()
		cmd.Stdin = f
		c.result = "hit"
		cmd.Args[len(cmd.Args)-1] += " && cd /tmp/fk-cache && tar -xf -"
	}
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("prepare cache: %w", err)
	}
	fmt.Fprintln(log, "[cache]", c.result)
	return nil
}

func (c *buildCache) save(ctx context.Context, name string) error {
	file, err := c.slot.stage()
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	defer file.Close()
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	cmd := dockerCLI(ctx, "exec", name, "tar", "-cf", "-", "-C", "/tmp/fk-cache", ".")
	r, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err = cmd.Start(); err != nil {
		return err
	}
	err = c.slot.encode(file, r)
	if err != nil {
		cancel()
	} else {
		_, err = io.Copy(io.Discard, r)
	}
	if err = errors.Join(err, cmd.Wait(), file.Close(), ctx.Err()); err != nil {
		return err
	}
	return os.Rename(file.Name(), c.slot.file())
}
