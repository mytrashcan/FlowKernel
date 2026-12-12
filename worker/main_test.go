package main

import "testing"

func TestRun(t *testing.T) {
	for name, expected := range map[string]int{"success": 0, "failure": 1, "unknown": 2} {
		if code := run([]string{name}); code != expected {
			t.Errorf("%s: got %d, want %d", name, code, expected)
		}
	}
	if run(nil) != 2 {
		t.Fatal("missing argument accepted")
	}
}
