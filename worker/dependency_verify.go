package main

import (
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
)

var probes = map[string]string{
	"npm":   "npm ci --offline --ignore-scripts --no-audit --no-fund",
	"pip":   "python -m pip install --dry-run --ignore-installed --no-index --only-binary=:all: -r requirements.txt",
	"go":    "GOWORK=off GOTOOLCHAIN=local GOPROXY=off go list -mod=readonly -deps -test ./...",
	"maven": "mvn -B -o dependency:resolve",
	"gradle": `cat > /tmp/check.gradle <<'GRADLE'
` + gradleResolution + `
GRADLE
gradle --offline --no-daemon -I /tmp/check.gradle flowkernelResolve`,
}

// Explicit checks can evaluate trusted build configuration. No workflow step
// is copied, and no package or workspace changes are persisted.
func verifyPackages(ctx context.Context, work string, w workflow, out io.Writer) error {
	command, ok := probes[w.Cache]
	if !ok {
		return fmt.Errorf("no offline probe for %s", w.Cache)
	}
	dir, err := os.MkdirTemp("", "fk-probe-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	cache := *w.cache
	cache.requireHit = true
	probe := workflow{Version: 1, Cache: w.Cache, Image: w.Image, cache: &cache, Steps: []step{{Name: "Check dependencies", Run: command}}}
	if err = executeDocker(ctx, work, filepath.Join(dir, "unused"), dir, probe, io.Discard); err != nil {
		return fmt.Errorf("%s offline resolution failed; check the image, manifests and prepared packages: %w", w.Cache, err)
	}
	fmt.Fprintln(out, "Offline dependency resolution passed:", w.Cache)
	return nil
}
