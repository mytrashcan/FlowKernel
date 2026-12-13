package main

import (
	"archive/tar"
	"bytes"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestSnapshot(t *testing.T) {
	for _, name := range []string{"ok", "../escape", "/absolute", "link"} {
		var data bytes.Buffer
		w := tar.NewWriter(&data)
		kind := byte(tar.TypeReg)
		if name == "link" {
			kind = tar.TypeSymlink
		}
		if err := w.WriteHeader(&tar.Header{Name: name, Typeflag: kind}); err != nil {
			t.Fatal(err)
		}
		w.Close()
		dir := t.TempDir()
		err := snapshot(&data, dir)
		if (err == nil) != (name == "ok") {
			t.Fatalf("%s: %v", name, err)
		}
		if name == "ok" {
			if _, err := os.Stat(filepath.Join(dir, name)); err != nil {
				t.Fatal(err)
			}
		}
	}
}
func TestBuildEnvironment(t *testing.T) {
	t.Setenv("FLOWKERNEL_TOKEN", "test-secret")
	t.Setenv("SPRING_DATASOURCE_PASSWORD", "test-secret")
	if strings.Contains(strings.Join(buildEnv(), "\n"), "test-secret") {
		t.Fatal("secret passed to build")
	}
}

func TestExtractGitArchive(t *testing.T) {
	repo := t.TempDir()
	git := func(args ...string) string {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = repo
		out, err := cmd.Output()
		if err != nil {
			t.Fatalf("git %v: %v", args, err)
		}
		return strings.TrimSpace(string(out))
	}
	git("init", "-q")
	file := filepath.Join(repo, "sample.txt")
	if err := os.WriteFile(file, []byte("pinned"), 0600); err != nil {
		t.Fatal(err)
	}
	git("add", "sample.txt")
	tree := git("write-tree")
	if err := os.WriteFile(file, []byte("newer"), 0600); err != nil {
		t.Fatal(err)
	}
	work := t.TempDir()
	if err := extractGitArchive(t.Context(), repo, tree, work, io.Discard); err != nil {
		t.Fatal(err)
	}
	if data, err := os.ReadFile(filepath.Join(work, "sample.txt")); err != nil || string(data) != "pinned" {
		t.Fatalf("expected pinned tree, got %q, %v", data, err)
	}
	if err := extractGitArchive(t.Context(), repo, "missing-tree", t.TempDir(), io.Discard); err == nil {
		t.Fatal("missing tree must fail")
	}
}
