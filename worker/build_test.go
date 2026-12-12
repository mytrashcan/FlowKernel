package main

import (
	"archive/tar"
	"bytes"
	"os"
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
