package main

import (
	"path/filepath"
	"strings"
	"testing"

	"flowkernel/worker/rpc"
)

func TestCheckout(t *testing.T) {
	sha := strings.Repeat("a", 40)
	for _, tc := range []struct{ source, module, dir, tree string }{
		{"flowkernel", "worker", "local", sha + ":worker"},
		{"alpha", ".", filepath.Join("data", ".git-cache", "repo-alpha.git"), sha},
		{"beta", "cmd/service", filepath.Join("data", ".git-cache", "repo-beta.git"), sha + ":cmd/service"},
	} {
		repo, tree, err := checkout(&rpc.Assignment{Source: tc.source, ModuleDir: tc.module, Revision: sha}, "local", "data")
		if err != nil || repo != tc.dir || tree != tc.tree {
			t.Fatalf("%s: %s %s %v", tc.source, repo, tree, err)
		}
	}
	for _, a := range []*rpc.Assignment{
		{Source: "../other", ModuleDir: ".", Revision: sha},
		{Source: "demo", ModuleDir: "../outside", Revision: sha},
		{Source: "demo", ModuleDir: "app", Revision: "main"},
	} {
		if _, _, err := checkout(a, "local", "data"); err == nil {
			t.Fatal("invalid assignment accepted")
		}
	}
}
