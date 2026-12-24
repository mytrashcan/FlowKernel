package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sync"
	"time"
)

var stepID = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9_-]{0,39}$`)

func validateGraph(w *workflow) error {
	ids := make(map[string]int)
	for i, s := range w.Steps {
		if w.Version == 1 {
			if s.ID != "" || s.Needs != nil {
				return errors.New("id and needs require workflow version 2")
			}
			continue
		}
		if !stepID.MatchString(s.ID) {
			return fmt.Errorf("invalid step id at position %d", i+1)
		}
		if _, ok := ids[s.ID]; ok {
			return fmt.Errorf("duplicate step id: %s", s.ID)
		}
		ids[s.ID] = i
		if s.Name == "" {
			w.Steps[i].Name = s.ID
		}
	}
	if w.Version == 1 {
		return nil
	}
	visiting, done := map[string]bool{}, map[string]bool{}
	var visit func(string) error
	visit = func(id string) error {
		if done[id] {
			return nil
		}
		if visiting[id] {
			return fmt.Errorf("cyclic dependency at %s", id)
		}
		visiting[id] = true
		seen := map[string]bool{}
		for _, need := range w.Steps[ids[id]].Needs {
			if _, ok := ids[need]; !ok || seen[need] {
				return fmt.Errorf("unknown or duplicate dependency for %s", id)
			}
			seen[need] = true
			if err := visit(need); err != nil {
				return err
			}
		}
		visiting[id] = false
		done[id] = true
		return nil
	}
	for _, s := range w.Steps {
		if err := visit(s.ID); err != nil {
			return err
		}
	}
	return nil
}

type stepState struct {
	ID      string   `json:"id"`
	Name    string   `json:"name"`
	Needs   []string `json:"needs"`
	Status  string   `json:"status"`
	Elapsed int64    `json:"elapsedMs"`
}

func saveSteps(file string, states []stepState) error {
	data, err := json.Marshal(states)
	if err != nil {
		return err
	}
	tmp := file + ".tmp"
	if err = os.WriteFile(tmp, data, 0600); err != nil {
		return err
	}
	if err = os.Rename(tmp, file); err != nil {
		_ = os.Remove(tmp)
	}
	return err
}

type stepResult struct {
	index   int
	elapsed int64
	err     error
}

// Only this loop changes state. A completion frees a slot immediately, even
// when a sibling in the same level is still running.
func scheduleGraph(ctx context.Context, steps []step, file string, run func(context.Context, step) error) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	states := make([]stepState, len(steps))
	ids := make(map[string]int)
	for i, s := range steps {
		ids[s.ID] = i
		states[i] = stepState{ID: s.ID, Name: s.Name, Needs: append([]string{}, s.Needs...), Status: "WAITING"}
	}
	results := make(chan stepResult, 2)
	running, remaining := 0, len(steps)
	var first error
	for remaining > 0 {
		changed := false
		for i, s := range steps {
			if states[i].Status != "WAITING" {
				continue
			}
			ready, blocked := true, false
			for _, id := range s.Needs {
				switch states[ids[id]].Status {
				case "SUCCEEDED":
				case "SKIPPED", "FAILED", "CANCELLED":
					blocked = true
				default:
					ready = false
				}
			}
			if blocked || ctx.Err() != nil {
				states[i].Status = "SKIPPED"
				remaining--
				changed = true
				continue
			}
			if !ready || running >= 2 {
				continue
			}
			states[i].Status = "RUNNING"
			running++
			changed = true
			go func() {
				start := time.Now()
				err := run(ctx, s)
				results <- stepResult{i, time.Since(start).Milliseconds(), err}
			}()
		}
		if err := saveSteps(file, states); err != nil {
			cancel()
			for ; running > 0; running-- {
				<-results
			}
			return err
		}
		if running == 0 {
			if !changed && remaining > 0 {
				return errors.New("unresolvable step dependencies")
			}
			continue
		}
		r := <-results
		running--
		remaining--
		state := &states[r.index]
		state.Elapsed = r.elapsed
		state.Status = "SUCCEEDED"
		if ctx.Err() != nil {
			state.Status = "CANCELLED"
		} else if r.err != nil {
			state.Status = "FAILED"
			if first == nil {
				first = fmt.Errorf("step %s failed: %w", state.ID, r.err)
			}
		}
	}
	if err := saveSteps(file, states); err != nil {
		return err
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	return first
}

// Each command has one output writer for stdout and stderr. Only complete
// lines reach the shared log. Bound even a newline-free stream by the log cap.
type stepLog struct {
	values  secretValues
	lock    *sync.Mutex
	dst     io.Writer
	id      string
	pending []byte
}

func (l *stepLog) Write(p []byte) (int, error) {
	total := len(p)
	for len(p) > 0 {
		line, rest, complete := bytes.Cut(p, []byte{'\n'})
		l.pending = append(l.pending, line[:min(len(line), (512<<10)-len(l.pending))]...)
		if complete || len(l.pending) == 512<<10 {
			if err := l.flush(); err != nil {
				return total - len(p), err
			}
		}
		p = rest
	}
	return total, nil
}

func (l *stepLog) flush() error {
	l.lock.Lock()
	defer l.lock.Unlock()
	line := l.pending
	if l.values.contains(line) || (len(l.values) > 0 && len(line) == 512<<10) {
		line = []byte("[redacted]")
	}
	_, err := fmt.Fprintf(l.dst, "[%s] %s\n", l.id, line)
	l.pending = l.pending[:0]
	return err
}

func executeGraph(ctx context.Context, w workflow, name string, input io.Reader, out io.Writer, dir string, log io.Writer) (err error) {
	// One container and one resource budget per build. The watchdog also covers
	// a worker crash while the engine is still alive.
	image := w.Image
	if w.cache != nil {
		image = w.cache.image
	}
	args := append(w.limits(name), "--detach", image, "-ec", fmt.Sprintf("exec sleep %d", watchdogSeconds(ctx)))
	start := dockerCLI(ctx, args...)
	start.Stderr = log
	if err = start.Start(); err != nil {
		return fmt.Errorf("start Docker: %w", err)
	}
	defer func() {
		cleanup, cancel := context.WithTimeout(context.Background(), 8*time.Second)
		defer cancel()
		if cleanupErr := dockerCLI(cleanup, "rm", "--force", name).Run(); cleanupErr != nil && err == nil {
			err = fmt.Errorf("remove build container: %w", cleanupErr)
		}
	}()
	if err = start.Wait(); err != nil {
		return fmt.Errorf("Docker workflow failed: %w", err)
	}
	unpack := dockerCLI(ctx, "exec", "-i", name, "/bin/sh", "-ec", `mkdir -p "$HOME" /tmp/work && cd /tmp/work && tar -xf -`)
	unpack.Stdin = input
	unpack.Stderr = log
	if err = unpack.Run(); err != nil {
		return fmt.Errorf("unpack source: %w", err)
	}
	if w.cache != nil {
		if err = w.cache.restore(ctx, name, log); err != nil {
			return err
		}
	} else if w.Cache != "" {
		if err = dockerCLI(ctx, "exec", name, "mkdir", "/tmp/fk-cache").Run(); err != nil {
			return err
		}
	}
	if err = runSteps(ctx, w, name, dir, log); err != nil {
		return err
	}
	if w.Artifact != "" {
		if err = collectArtifact(ctx, w, name, out, log); err != nil {
			return err
		}
	}
	if w.cache != nil && w.cache.result == "miss" {
		if w.cache.save(ctx, name) != nil {
			fmt.Fprintln(log, "[cache] skipped save")
		} else {
			fmt.Fprintln(log, "[cache] saved")
		}
	}
	return ctx.Err()
}

func runSteps(ctx context.Context, w workflow, name, dir string, log io.Writer) error {
	var lock sync.Mutex
	return scheduleGraph(ctx, w.Steps, filepath.Join(dir, "steps.json"), func(ctx context.Context, s step) error {
		stream := &stepLog{lock: &lock, dst: log, id: s.ID, values: w.values}
		if _, err := fmt.Fprintln(stream, "[step]", s.Name); err != nil {
			return err
		}
		cmd := w.command(ctx, name, s)
		cmd.Stdout, cmd.Stderr = stream, stream
		runErr := cmd.Run()
		if len(stream.pending) > 0 {
			return errors.Join(runErr, stream.flush())
		}
		return runErr
	})
}

func collectArtifact(ctx context.Context, w workflow, name string, out, log io.Writer) error {
	if len(w.values) > 0 {
		out = &checkedOutput{dst: out, values: w.values}
	}
	output := &artifactWriter{output: out}
	collect := dockerCLI(ctx, "exec", "--workdir=/tmp/work", name, "/bin/sh", "-ec",
		`test -f "$1" && test ! -L "$1" && cat "$1"`, "flowkernel", w.Artifact)
	collect.Stdout, collect.Stderr = output, log
	if err := collect.Run(); err != nil {
		return fmt.Errorf("collect artifact: %w", err)
	}
	if output.written == 0 {
		return errors.New("empty artifact")
	}
	fmt.Fprintln(log, "[artifact]", w.Artifact, output.written)
	return nil
}
