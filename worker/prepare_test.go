package main

import (
	"bytes"
	"context"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestEnvironmentArguments(t *testing.T) {
	for _, input := range []string{"prepare", "prepare image --help", "doctor image alpine --download", "prepare image alpine --download", "benchmark image alpine", "doctor go . --download", "benchmark go . --download", "prepare image repo;sh", "prepare go . --pull"} {
		if environmentCommand(strings.Fields(input), io.Discard) == nil {
			t.Errorf("accepted %q", input)
		}
	}
	if environmentCommand([]string{"doctor", "go", t.TempDir()}, io.Discard) == nil {
		t.Error("accepted missing module")
	}
}

func TestPrepareWithoutExecutingProject(t *testing.T) {
	dir := t.TempDir()
	manifests := map[string]string{"go.mod": "module example.org/check\n\ngo 1.23\n", "go.sum": "", "main.go": "package main\nfunc init(){panic(\"must not run\")}\nfunc main(){}\n", "main_test.go": "package main\nimport \"testing\"\nfunc TestNever(t *testing.T){t.Fatal()}\n"}
	for name, data := range manifests {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("GOPROXY", "off")
	var out bytes.Buffer
	if err := environmentCommand([]string{"prepare", "go", dir, "--download"}, &out); err != nil {
		t.Fatalf("%v: %s", err, out.String())
	}
	if !strings.Contains(out.String(), "prepared compile_ms=") {
		t.Fatal(out.String())
	}
	for name, data := range manifests {
		b, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil || string(b) != data {
			t.Errorf("changed %s", name)
		}
	}
}

func TestWatchdogSeconds(t *testing.T) {
	if watchdogSeconds(context.Background()) != 180 {
		t.Fatal("missing fallback")
	}
	for seconds, want := range map[int]int{3: 3, 30: 30, 420: 420, 1900: 1800} {
		ctx, cancel := context.WithTimeout(context.Background(), time.Duration(seconds)*time.Second)
		got := watchdogSeconds(ctx)
		cancel()
		if got != want {
			t.Errorf("%ds: got %d, want %d", seconds, got, want)
		}
	}
}
