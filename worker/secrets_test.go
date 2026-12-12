package main

import (
	"bytes"
	"io"
	"strings"
	"sync"
	"testing"
)

func TestSecretBoundaries(t *testing.T) {
	const value = "  project-$'token=1234 "
	values := secretValues{"FK_TOKEN": value, "FK_OTHER": "other-value"}
	w := workflow{Version: 2, values: values, Steps: []step{{Secrets: []string{"FK_TOKEN"}}}}
	cmd := w.command(t.Context(), "test", w.Steps[0])
	if strings.Contains(strings.Join(append(cmd.Args, cmd.Env...), " "), value) {
		t.Fatal("secret in process metadata")
	}
	input, err := io.ReadAll(cmd.Stdin)
	if err != nil || string(input) != value+"\n" {
		t.Fatal("unexpected secret payload")
	}
	for i := 1; i < len(value); i++ {
		var dst bytes.Buffer
		writer := stepLog{lock: &sync.Mutex{}, id: "test", dst: &dst, values: values}
		writer.Write([]byte("first\n" + value[:i]))
		writer.Write([]byte(value[i:] + "\nlast"))
		writer.flush()
		if dst.String() != "[test] first\n[test] [redacted]\n[test] last\n" {
			t.Fatal("log was not redacted")
		}
		dst.Reset()
		artifact := checkedOutput{dst: &dst, values: values}
		artifact.Write([]byte(value[:i]))
		if _, err = artifact.Write([]byte(value[i:])); err == nil || strings.Contains(dst.String(), value) {
			t.Fatal("unsafe output")
		}
	}
}

func TestSecretNames(t *testing.T) {
	for _, names := range [][]string{{"PATH"}, {"FK_A", "FK_A"}, {"FK_bad"}, {"FK_FOO=bar"}} {
		w := workflow{Version: 2, Steps: []step{{Secrets: names}}}
		if _, err := w.requested(); err == nil {
			t.Fatal("accepted invalid names")
		}
	}
	w := workflow{Version: 1, Steps: []step{{Secrets: []string{"FK_A"}}}}
	if _, err := w.requested(); err == nil {
		t.Fatal("accepted v1 secrets")
	}
	w.Version = 2
	if err := w.resolve(t.Context(), nil, nil); err == nil {
		t.Fatal("ran without secrets")
	}
}
