package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestRegistryCandidateLifecycle(t *testing.T) {
	dir := t.TempDir()
	path := func(name string) string { return filepath.Join(dir, name) }
	first, second, final := path("first"), path("second"), path("final")
	add := func(input, output, name, digest, mode string) error {
		return registryCommand([]string{"add", input, output, name, "linux/arm64", strings.Repeat(digest, 64), mode, "reports", "qa"})
	}
	if err := add("-", first, "edge", "a", "mtls"); err != nil {
		t.Fatal(err)
	}
	if err := enrolled("edge", first); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{
		{"alpha", "b", "mtls"}, {"edge", "b", "ssh"}, {"other", "a", "ssh"}, {"other", "b", "tls"}, {"other", "z", "mtls"},
	} {
		if err := add(first, second, args[0], args[1], args[2]); err == nil {
			t.Fatal("accepted invalid worker", args[0])
		}
	}
	if err := add(first, first, "other", "b", "ssh"); err == nil {
		t.Fatal("overwrote registry")
	}
	if err := add(first, second, "other", "b", "ssh"); err != nil {
		t.Fatal(err)
	}
	if err := enrolled("other", second); err == nil {
		t.Fatal("issued to SSH worker")
	}
	if err := registryCommand([]string{"remove", second, final, "typo"}); err == nil {
		t.Fatal("removed unknown name")
	}
	if err := registryCommand([]string{"remove", second, final, "edge"}); err != nil {
		t.Fatal(err)
	}
	entries, err := readRegistry(final)
	if err != nil || len(entries) != 1 || entries[0].Name != "other" || strings.Join(entries[0].Sources, ",") != "reports,qa" {
		t.Fatal("unexpected remaining worker", err)
	}
	if err := enrolled("edge", second); err != nil {
		t.Fatal("input changed", err)
	}
	if err := registryCommand([]string{"remove", final, path("empty"), "other"}); err != nil {
		t.Fatal(err)
	}
	if list, err := readRegistry(path("empty")); err != nil || len(list) != 0 {
		t.Fatal("invalid empty registry", err)
	}
}

func TestRegistryRejectsAmbiguousTransport(t *testing.T) {
	path := filepath.Join(t.TempDir(), "input")
	for _, option := range []string{`"requireTls":true,"requireTls":false`, `"requireTLS":true`, `"requireTls":null`, `"requireTls":0`, `"extra":""`} {
		raw := `[{"name":"edge","platform":"linux/arm64","sources":["demo"],"tokenSha256":"` + strings.Repeat("a", 64) + `",` + option + ` }]`
		if err := os.WriteFile(path, []byte(raw), 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := readRegistry(path); err == nil {
			t.Fatal("allowed", option)
		}
	}
}
