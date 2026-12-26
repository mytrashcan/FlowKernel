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
	"pip":    {[]string{"PIP_NO_INDEX=1", "PIP_FIND_LINKS=/tmp/fk-cache/wheels", "PIP_DISABLE_PIP_VERSION_CHECK=1", "PIP_NO_CACHE_DIR=1"}, []string{"requirements.txt", "requirements.lock", "constraints.txt", "pyproject.toml", "poetry.lock", "uv.lock"}},
	"cargo":  {[]string{"CARGO_HOME=/tmp/fk-cache/cargo"}, []string{"Cargo.toml", "Cargo.lock", "config.toml"}},
}
var imageDigest = regexp.MustCompile("^sha256:[a-f0-9]{64}$")

type buildCache struct {
	slot       cacheSlot
	prepared   cacheSlot
	image      string
	result     string
	requireHit bool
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
		if d.Type()&os.ModeSymlink != 0 {
			return errors.New("dependency inputs must not contain links")
		}
		match := inputs[d.Name()]
		if profile == "pip" && (strings.HasSuffix(d.Name(), ".txt") || strings.HasSuffix(d.Name(), ".in")) {
			match = true
		}
		if profile == "gradle" && (strings.HasSuffix(d.Name(), ".gradle") || strings.HasSuffix(d.Name(), ".gradle.kts") || strings.HasSuffix(d.Name(), ".lockfile") || strings.HasSuffix(d.Name(), ".toml")) {
			match = true
		}
		if d.IsDir() || !match {
			return nil
		}
		if !d.Type().IsRegular() {
			return errors.New("dependency input must be a regular file")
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
	id, err := localImage(ctx, w.Image)
	if err != nil {
		return err
	}
	key, err := cacheKey(work, a, w.Cache, id)
	if err != nil {
		return err
	}
	if !sourcePattern.MatchString(a.Source) {
		return errors.New("invalid cache project")
	}
	w.cache = newBuildCache(root, a.Source, key, id)
	return nil
}

func newBuildCache(root, project string, key [32]byte, image string) *buildCache {
	return &buildCache{slot: cacheSlot{root: root, key: key, project: project}, prepared: cacheSlot{root: root, key: key, project: project, pinned: true}, image: image}
}

// Only the operator CLI can write prepared entries. Regular builds cannot
// replace one with a cache produced by workflow steps.
func (c *buildCache) open() (*os.File, string) {
	if f := c.prepared.open(); f != nil {
		return f, "prepared"
	}
	if f := c.slot.open(); f != nil {
		return f, "build"
	}
	return nil, "missing"
}

func (c *buildCache) restore(ctx context.Context, name string, log io.Writer) error {
	cmd := dockerCLI(ctx, "exec", "-i", name, "/bin/sh", "-ec", "mkdir /tmp/fk-cache")
	c.result = "miss"
	if f, origin := c.open(); f != nil {
		fmt.Fprintln(log, "[cache] source", origin)
		defer f.Close()
		cmd.Stdin = f
		c.result = "hit"
		cmd.Args[len(cmd.Args)-1] += " && cd /tmp/fk-cache && tar -xf -"
	}
	if c.requireHit && c.result != "hit" {
		return errors.New("cache entry changed during dependency check")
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
	return c.slot.publish(file.Name())
}
