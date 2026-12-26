package main

import (
	"archive/tar"
	"bytes"
	"crypto/sha256"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestPreparationBoundaries(t *testing.T) {
	t.Setenv("FLOWKERNEL_CACHE_DIR", t.TempDir())
	for _, input := range []string{"doctor deps . --download", "doctor deps . --project ../escape --branch main --image demo", "prepare deps . --project demo --branch main --image demo --module ../outside", "prepare deps . --project demo --image demo", "benchmark deps .", "cache", "cache clear demo", "cache list ..", "cache clear demo --all"} {
		if environmentCommand(strings.Fields(input), io.Discard) == nil {
			t.Fatal(input)
		}
	}
	w := workflow{Cache: "npm", cache: &buildCache{image: "pinned"}, Steps: []step{{Name: "fail", Run: "untrusted-command"}}}
	repo := "https://packages.example.org/approved"
	for _, network := range []string{"", "host", "none", "bridge", "default", "container:test", "--privileged", "net,ip=bad"} {
		if _, err := fetchArgs(w, "test", network, repo); err == nil {
			t.Fatal(network)
		}
	}
	for _, bad := range []string{"", "http://packages.example.org", "https://user:key@repo.test", "https://repo.test?secret", "https://repo.test/a;cmd", "https://repo.test/<>"} {
		if _, err := fetchArgs(w, "test", "approved", bad); err == nil {
			t.Fatal(bad)
		}
	}
	for profile := range packageFetch {
		w.Cache = profile
		args, err := fetchArgs(w, "test", "approved", repo)
		if err != nil {
			t.Fatal(err)
		}
		command := strings.Join(args, " ")
		for _, need := range []string{"--network=approved", "--pull=never", "--read-only", "--user=10001:10001", "--cap-drop=ALL", "pinned"} {
			if !strings.Contains(command, need) {
				t.Fatalf("%s missing %s", profile, need)
			}
		}
		if strings.Contains(command, "untrusted-command") || !strings.Contains(strings.Join(w.limits("build"), " "), "--network=none") {
			t.Fatal("preparation changed build policy")
		}
	}
}

func TestOfflineProjectCache(t *testing.T) {
	root, mirror := t.TempDir(), t.TempDir()
	t.Setenv("FLOWKERNEL_CACHE_DIR", root)
	t.Setenv("FLOWKERNEL_DEPENDENCY_ROOT", mirror)
	dir := filepath.Join(mirror, "web", "pip")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	writeFixture(t, dir, "demo.whl", "wheel")
	key := sha256.Sum256([]byte("fixture"))
	cache := newBuildCache(root, "web", key, "demo")
	if err := importPackages(cache.prepared, "pip"); err != nil {
		t.Fatal(err)
	}
	check := func() {
		f, source := cache.open()
		if f == nil || source != "prepared" {
			t.Fatal(source)
		}
		defer f.Close()
		r := tar.NewReader(f)
		h, err := r.Next()
		if err != nil || h.Name != "wheels/demo.whl" {
			t.Fatal(h, err)
		}
		data, err := io.ReadAll(r)
		if err != nil || string(data) != "wheel" {
			t.Fatal(string(data), err)
		}
	}
	check()
	other := newBuildCache(root, "api", key, "demo")
	if f, _ := other.open(); f != nil {
		f.Close()
		t.Fatal("project mismatch")
	}
	if err := importPackages(cache.slot, "pip"); err != nil {
		t.Fatal(err)
	}
	writeFixture(t, dir, "secret.env", "never import")
	if err := importPackages(cache.prepared, "pip"); err == nil {
		t.Fatal("invalid import")
	}
	check()
	if err := os.Remove(filepath.Join(dir, "secret.env")); err != nil {
		t.Fatal(err)
	}
	for i := 1; i < cacheSlots; i++ {
		s := cache.prepared
		s.key[0] += byte(i)
		if err := importPackages(s, "pip"); err != nil {
			t.Fatal(err)
		}
	}
	extra := cache.prepared
	extra.key[0] += cacheSlots
	if err := importPackages(extra, "pip"); err == nil {
		t.Fatal("exceeded per-project quota")
	}
	var out bytes.Buffer
	if err := manageCache([]string{"list", "web"}, &out); err != nil || !strings.Contains(out.String(), "entries=17 ") {
		t.Fatal(out.String(), err)
	}
	if err := manageCache([]string{"clear", "api", "--confirm"}, io.Discard); err != nil {
		t.Fatal(err)
	}
	check()
	writeFixture(t, root, "private.txt", "unrelated")
	if err := manageCache([]string{"clear", "web", "--confirm"}, io.Discard); err != nil {
		t.Fatal(err)
	}
	if f, _ := cache.open(); f != nil {
		f.Close()
		t.Fatal("cache still present")
	}
	entries, err := os.ReadDir(root)
	if err != nil || len(entries) != 1 || entries[0].Name() != "private.txt" {
		t.Fatal(entries, err)
	}
}

func TestFailedProducerAndLegacySnapshot(t *testing.T) {
	slot := cacheSlot{root: t.TempDir(), project: "app", key: sha256.Sum256([]byte("key"))}
	var buf bytes.Buffer
	tw := tar.NewWriter(&buf)
	if err := tw.WriteHeader(&tar.Header{Name: "ok", Mode: 0600}); err != nil {
		t.Fatal(err)
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	sentinel := errors.New("producer failed")
	if err := slot.receive(io.NopCloser(bytes.NewReader(buf.Bytes())), func() error { return sentinel }); !errors.Is(err, sentinel) {
		t.Fatal(err)
	}
	if slot.open() != nil {
		t.Fatal("published failed preparation")
	}
	sum := sha256.Sum256(buf.Bytes())
	wire := append(append(slot.key[:], sum[:]...), buf.Bytes()...)
	if err := os.WriteFile(slot.file(), wire, 0600); err != nil {
		t.Fatal(err)
	}
	f := slot.open()
	if f == nil {
		t.Fatal("legacy entry unreadable")
	}
	defer f.Close()
	got, err := io.ReadAll(f)
	if err != nil || !bytes.Equal(got, buf.Bytes()) {
		t.Fatal(err)
	}
}

func TestRejectLinksInImport(t *testing.T) {
	root := t.TempDir()
	t.Setenv("FLOWKERNEL_DEPENDENCY_ROOT", root)
	dir := filepath.Join(root, "test", "npm")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	writeFixture(t, root, "outside", "secret")
	if err := os.Symlink(filepath.Join(root, "outside"), filepath.Join(dir, "link")); err != nil {
		t.Skip(err)
	}
	if err := checkModule(dir); err == nil {
		t.Fatal("symlink in module")
	}
	if err := importPackages(cacheSlot{root: t.TempDir(), project: "test"}, "npm"); err == nil {
		t.Fatal("symlink imported")
	}
}

func TestCacheClearBeforeFirstSave(t *testing.T) {
	root := filepath.Join(t.TempDir(), "missing")
	t.Setenv("FLOWKERNEL_CACHE_DIR", root)
	var out bytes.Buffer
	args := []string{"clear", "shop", "--confirm"}
	if err := manageCache(args, &out); err != nil || out.String() != "project=shop entries=0 bytes=0 cleared=true\n" {
		t.Fatalf("clear: %v %q", err, out.String())
	}
	if _, err := os.Stat(root); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("unexpected cache creation")
	}
	if err := withCacheLock(root, func() error { return nil }); !errors.Is(err, os.ErrNotExist) || strings.Contains(err.Error(), "busy") {
		t.Fatalf("missing root: %v", err)
	}
	if err := os.MkdirAll(filepath.Join(root, ".fk-publish"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := manageCache(args, io.Discard); !errors.Is(err, os.ErrExist) || !strings.Contains(err.Error(), "cache busy") {
		t.Fatalf("held lock: %v", err)
	}
}
