package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestGraphValidation(t *testing.T) {
	work := t.TempDir()
	for _, yaml := range []string{
		"version: 1\nimage: demo:1\nsteps: [{id: a, name: Old, run: hello}]",
		"version: 2\nimage: demo:1\nsteps: [{name: Missing, run: hello}]",
		"version: 2\nimage: demo:1\nsteps: [{id: a, run: hello}, {id: a, run: hello}]",
		"version: 2\nimage: demo:1\nsteps: [{id: a, needs: [z], run: hello}]",
		"version: 2\nimage: demo:1\nsteps: [{id: a, needs: [b], run: hello}, {id: b, needs: [a], run: hello}]",
		"version: 2\nimage: demo:1\nsteps: [{id: a, run: hello}, {id: b, needs: [a, a], run: hello}]",
	} {
		if err := os.WriteFile(filepath.Join(work, workflowFile), []byte(yaml), 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := loadWorkflow(work, "demo:1"); err == nil {
			t.Fatalf("accepted %s", yaml)
		}
	}
}

func readStates(t *testing.T, file string) map[string]string {
	t.Helper()
	data, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(data, []byte("private command")) {
		t.Fatal("exposed command")
	}
	var states []stepState
	if err = json.Unmarshal(data, &states); err != nil {
		t.Fatal(err)
	}
	result := map[string]string{}
	for _, s := range states {
		result[s.ID] = s.Status
	}
	return result
}

func TestGraphScheduling(t *testing.T) {
	file := filepath.Join(t.TempDir(), "steps.json")
	steps := []step{
		{ID: "downstream", Needs: []string{"publish"}},
		{ID: "publish", Needs: []string{"bad", "ok"}},
		{ID: "bad", Run: "private command"}, {ID: "ok"}, {ID: "independent"},
	}
	ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
	defer cancel()
	running := make(chan string, 5)
	release := make(chan struct{})
	done := make(chan error, 1)
	go func() {
		done <- scheduleGraph(ctx, steps, file, func(ctx context.Context, s step) error {
			running <- s.ID
			select {
			case <-release:
			case <-ctx.Done():
				return ctx.Err()
			}
			if s.ID == "bad" {
				return errors.New("fail")
			}
			return nil
		})
	}()
	next := func() string {
		select {
		case id := <-running:
			return id
		case <-ctx.Done():
			t.Fatal("steps did not overlap")
			return ""
		}
	}
	first := map[string]bool{next(): true, next(): true}
	if !first["bad"] || !first["ok"] {
		t.Fatal(first)
	}
	select {
	case extra := <-running:
		t.Fatalf("parallelism exceeded: %s", extra)
	case <-time.After(50 * time.Millisecond):
	}
	close(release)
	if next() != "independent" {
		t.Fatal("unexpected dependency execution")
	}
	if err := <-done; err == nil || !strings.Contains(err.Error(), "bad") {
		t.Fatal(err)
	}
	expected := map[string]string{"downstream": "SKIPPED", "publish": "SKIPPED", "bad": "FAILED", "ok": "SUCCEEDED", "independent": "SUCCEEDED"}
	if got := readStates(t, file); !reflect.DeepEqual(got, expected) {
		t.Fatal(got)
	}
}

func TestGraphCancellation(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	file := filepath.Join(t.TempDir(), "steps.json")
	err := scheduleGraph(ctx, []step{{ID: "one"}, {ID: "two", Needs: []string{"one"}}}, file, func(ctx context.Context, s step) error {
		cancel()
		return ctx.Err()
	})
	if !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	got := readStates(t, file)
	if got["one"] != "CANCELLED" || got["two"] != "SKIPPED" {
		t.Fatal(got)
	}
}

func TestDockerGraph(t *testing.T) {
	if os.Getenv("FLOWKERNEL_TEST_DOCKER") != "1" {
		t.Skip("requires Docker")
	}
	image := "python:3.13-slim"
	work := filepath.Join("..", "examples", "ci", "dag")
	w, err := loadWorkflow(work, image)
	if err != nil {
		t.Fatal(err)
	}
	// A sequential executor cannot pass this rendezvous.
	for i, other := range []string{"format", "unit"} {
		s := &w.Steps[i+1]
		s.Run = "touch results/" + s.ID + ".ready\n" +
			"timeout 10 sh -c 'until test -f results/" + other + ".ready; do sleep 0.05; done'\n" + s.Run
	}
	var logs bytes.Buffer
	dir := t.TempDir()
	out := filepath.Join(dir, "out")
	if err = executeDocker(t.Context(), work, out, dir, w, &logs); err != nil {
		t.Fatalf("%v %s", err, logs.String())
	}
	data, err := os.ReadFile(out)
	if err != nil || string(data) != "unit passed\nformat passed\n" {
		t.Fatalf("%q %v", data, err)
	}
	w.Steps[1].Run = "touch results/unit.ready; exit 4"
	dir = t.TempDir()
	err = executeDocker(t.Context(), work, filepath.Join(dir, "out"), dir, w, &logs)
	if err == nil || !strings.Contains(err.Error(), "unit") {
		t.Fatal(err)
	}
	states := readStates(t, filepath.Join(dir, "steps.json"))
	if states["unit"] != "FAILED" || states["format"] != "SUCCEEDED" || states["publish"] != "SKIPPED" {
		t.Fatal(states)
	}
}

func TestParallelLogLines(t *testing.T) {
	var dst bytes.Buffer
	var lock sync.Mutex
	a, b := &stepLog{lock: &lock, dst: &dst, id: "a"}, &stepLog{lock: &lock, dst: &dst, id: "b"}
	for _, v := range []struct {
		l *stepLog
		s string
	}{{a, "hel"}, {b, "ok\r\n\nnext\n"}, {a, "lo\nlast"}} {
		if n, err := v.l.Write([]byte(v.s)); err != nil || n != len(v.s) {
			t.Fatal(n, err)
		}
	}
	if err := a.flush(); err != nil {
		t.Fatal(err)
	}
	if dst.String() != "[b] ok\r\n[b] \n[b] next\n[a] hello\n[a] last\n" {
		t.Fatalf("%q", dst.String())
	}
	if _, err := a.Write(bytes.Repeat([]byte("x"), 2<<20)); err != nil || len(a.pending) > 512<<10 {
		t.Fatal(err)
	}
}
