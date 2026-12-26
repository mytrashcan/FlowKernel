package main

import (
	"archive/tar"
	"bytes"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"flowkernel/worker/rpc"
)

func writeFixture(t *testing.T, dir, name, data string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, name), []byte(data), 0600); err != nil {
		t.Fatal(err)
	}
}

func TestCacheInputs(t *testing.T) {
	dir := t.TempDir()
	for profile, lock := range map[string]string{"npm": "package-lock.json", "go": "go.sum", "pip": "requirements-dev.txt", "gradle": "gradle.lockfile", "maven": "pom.xml", "cargo": "Cargo.lock"} {
		t.Run(profile, func(t *testing.T) {
			a := &rpc.Assignment{Source: "one", Branch: "main", ModuleDir: ".", Image: "demo:1"}
			key := func(id string) [32]byte {
				k, err := cacheKey(dir, a, profile, id)
				if err != nil {
					t.Fatal(err)
				}
				return k
			}
			before := key("image")
			writeFixture(t, dir, "readme", "unrelated")
			if key("image") != before {
				t.Fatal("source change invalidated cache")
			}
			for _, field := range []*string{&a.Source, &a.Branch, &a.ModuleDir, &a.Image} {
				old := *field
				*field = "other"
				if key("image") == before {
					t.Fatal("shared cache scope")
				}
				*field = old
			}
			if key("new") == before {
				t.Fatal("image change ignored")
			}
			writeFixture(t, dir, lock, "v1")
			after := key("image")
			writeFixture(t, dir, lock, "v2")
			if before == after || key("image") == after {
				t.Fatal("manifest change ignored")
			}
		})
	}
	for _, bad := range []string{minimal + "cache: ../tmp", "version: 2\nimage: demo:1\ncache: npm\nsteps:\n  - id: test\n    run: echo hello\n    secrets: [FK_API]\n"} {
		writeFixture(t, dir, workflowFile, bad)
		if _, err := loadWorkflow(dir, "demo:1"); err == nil {
			t.Fatal("invalid cache policy accepted")
		}
	}
}

func TestCacheStorage(t *testing.T) {
	slot := cacheSlot{root: t.TempDir()}
	encode := func(name string, kind byte) error {
		var buf bytes.Buffer
		w := tar.NewWriter(&buf)
		if err := w.WriteHeader(&tar.Header{Name: name, Typeflag: kind, Size: 0}); err != nil {
			t.Fatal(err)
		}
		if err := w.Close(); err != nil {
			t.Fatal(err)
		}
		file, err := slot.stage()
		if err != nil {
			t.Fatal(err)
		}
		defer os.Remove(file.Name())
		defer file.Close()
		if err = slot.encode(file, &buf); err != nil {
			return err
		}
		if err = file.Close(); err != nil {
			t.Fatal(err)
		}
		return os.Rename(file.Name(), slot.file())
	}
	for _, bad := range []string{"/abs", "../escape", "a/../escape", "bad\\path"} {
		if encode(bad, tar.TypeReg) == nil {
			t.Fatal(bad)
		}
	}
	if encode("link", tar.TypeSymlink) == nil {
		t.Fatal("accepted link")
	}
	if err := encode("./nested/file", tar.TypeReg); err != nil {
		t.Fatal(err)
	}
	f := slot.open()
	if f == nil {
		t.Fatal("missing entry")
	}
	h, err := tar.NewReader(f).Next()
	f.Close()
	if err != nil || h.Name != "nested/file" {
		t.Fatal(h, err)
	}
	collision := slot
	collision.key[1] = 1
	if collision.file() != slot.file() || collision.open() != nil {
		t.Fatal("collision leaked data")
	}
	payload, err := os.ReadFile(slot.file())
	if err != nil {
		t.Fatal(err)
	}
	payload[65] ^= 1
	writeFixture(t, slot.root, filepath.Base(slot.file()), string(payload))
	if slot.open() != nil {
		t.Fatal("corruption ignored")
	}
	limited := cacheWriter{dst: io.Discard, left: 1}
	if _, err = limited.Write([]byte("ab")); err == nil {
		t.Fatal("quota ignored")
	}
}

func TestDockerCache(t *testing.T) {
	if os.Getenv("FLOWKERNEL_TEST_DOCKER") != "1" {
		t.Skip("requires Docker")
	}
	t.Setenv("FLOWKERNEL_CACHE_DIR", t.TempDir())
	dir := t.TempDir()
	const image = "node:22-bookworm-slim"
	const recipe = `version: 1
image: node:22-bookworm-slim
cache: npm
steps:
  - name: Prepare
    run: |
      test "$(npm config get cache)" = /tmp/fk-cache/npm
      mkdir -p "$npm_config_cache"
      if test -f "$npm_config_cache/marker"; then
        cat "$npm_config_cache/marker" > result
      else
        echo cold > result
        echo warm > "$npm_config_cache/marker"
      fi
  - name: Check
    run: test -s result
artifact: result
`
	writeFixture(t, dir, workflowFile, recipe)
	run := func(source, want string) {
		w, err := loadWorkflow(dir, image)
		if err != nil {
			t.Fatal(err)
		}
		var log bytes.Buffer
		a := &rpc.Assignment{Source: source, Branch: "main", ModuleDir: ".", Image: image}
		dest := filepath.Join(t.TempDir(), "artifact")
		start := time.Now()
		if err = w.prepareCache(t.Context(), dir, a, &log); err != nil {
			t.Fatal(err)
		}
		err = executeDocker(t.Context(), dir, dest, t.TempDir(), w, &log)
		t.Logf("%s %s %s %s", source, want, time.Since(start), log.String())
		if err != nil {
			t.Fatal(err)
		}
		data, err := os.ReadFile(dest)
		if err != nil || strings.TrimSpace(string(data)) != want {
			t.Fatal(fmt.Sprint(err), string(data))
		}
	}
	run("one", "cold")
	run("one", "warm")
	run("two", "cold")
	run("two", "warm")
	writeFixture(t, dir, "package-lock.json", "{}")
	run("one", "cold")
}

// Use the compiler's own trace to distinguish a real reuse from a restored marker.
func TestDockerGoCache(t *testing.T) {
	if os.Getenv("FLOWKERNEL_TEST_DOCKER") != "1" {
		t.Skip("requires Docker")
	}
	t.Setenv("FLOWKERNEL_CACHE_DIR", t.TempDir())
	dir := t.TempDir()
	const image = "golang:1.27.5-bookworm"
	writeFixture(t, dir, "go.mod", "module example.org/demo\n\ngo 1.25\n")
	writeFixture(t, dir, "main.go", "package main\nimport \"fmt\"\nfunc main(){fmt.Println(42)}\n")
	writeFixture(t, dir, workflowFile, `version: 2
image: golang:1.27.5-bookworm
cache: go
steps:
  - id: build
    run: GOPROXY=off GOTOOLCHAIN=local go build -x -o demo . 2>trace
  - id: verify
    needs: [build]
    run: test "$(./demo)" = 42
artifact: trace
`)
	for _, want := range []string{"miss", "hit", "hit"} {
		w, err := loadWorkflow(dir, image)
		if err != nil {
			t.Fatal(err)
		}
		var log bytes.Buffer
		a := &rpc.Assignment{Source: "go-demo", Branch: "main", ModuleDir: ".", Image: image}
		dest := filepath.Join(t.TempDir(), "trace")
		start := time.Now()
		if err = w.prepareCache(t.Context(), dir, a, &log); err != nil {
			t.Fatal(err)
		}
		err = executeDocker(t.Context(), dir, dest, t.TempDir(), w, &log)
		t.Logf("Go compiler %s %s %s", want, time.Since(start), log.String())
		if err != nil {
			t.Fatal(err)
		}
		trace, err := os.ReadFile(dest)
		if err != nil {
			t.Fatal(err)
		}
		if w.cache.result != want || bytes.Contains(trace, []byte("/compile ")) != (want == "miss") {
			t.Fatalf("unexpected compiler trace for %s: %.300s", w.cache.result, trace)
		}
	}
}
