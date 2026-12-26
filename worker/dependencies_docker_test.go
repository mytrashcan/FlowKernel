package main

import (
	"bytes"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"flowkernel/worker/rpc"
)

// This suite uses only fixed public fixtures on a disposable runner.
// Never enable it for arbitrary repositories on a production worker.
func TestDockerPreparedDependencies(t *testing.T) {
	if os.Getenv("FLOWKERNEL_TEST_PACKAGES") != "1" {
		t.Skip("requires isolated package integration runner")
	}
	const central = "https://repo.maven.apache.org/maven2"
	cases := []struct {
		profile, image, repo, command string
		files                         map[string]string
	}{
		{"npm", "node:22-bookworm-slim", "https://registry.npmjs.org", `npm ci --offline --no-audit --no-fund && node -e "if(!require('is-number')(42))process.exit(1)"`, map[string]string{
			"package.json":      `{"name":"fixture","version":"1.0.0","dependencies":{"is-number":"7.0.0"}}`,
			"package-lock.json": `{"name":"fixture","version":"1.0.0","lockfileVersion":3,"packages":{"":{"name":"fixture","version":"1.0.0","dependencies":{"is-number":"7.0.0"}},"node_modules/is-number":{"version":"7.0.0","resolved":"https://registry.npmjs.org/is-number/-/is-number-7.0.0.tgz"}}}`}},
		{"pip", "python:3.13-slim", "https://pypi.org/simple", `python -m pip install --no-index --only-binary=:all: --target /tmp/work/.fk-python -r requirements.txt && PYTHONPATH=/tmp/work/.fk-python python -c 'import six; assert six.__version__=="1.17.0"'`, map[string]string{"requirements.txt": "six==1.17.0\n"}},
		{"go", "golang:1.27.5-bookworm", "https://proxy.golang.org", "GOTOOLCHAIN=local GOPROXY=off go build ./...", map[string]string{"go.mod": "module example.org/app\n\ngo 1.25\n\nrequire go.yaml.in/yaml/v3 v3.0.6\n", "go.sum": fixtureSums(t, "go.yaml.in/yaml/v3 v3.0.6"), "main.go": `package main
import "go.yaml.in/yaml/v3"
func main(){_,_=yaml.Marshal(42)}`}},
		{"maven", "maven:3.9-eclipse-temurin-21", central, "mvn -B -o verify", map[string]string{
			"pom.xml":                 `<project><modelVersion>4.0.0</modelVersion><groupId>example</groupId><artifactId>demo</artifactId><version>1</version><dependencies><dependency><groupId>junit</groupId><artifactId>junit</artifactId><version>4.13.2</version></dependency></dependencies></project>`,
			"src/main/java/Demo.java": "class Demo { org.junit.Test t; }"}},
		{"gradle", "gradle:8-jdk21", central, "gradle --offline --no-daemon build", map[string]string{
			"settings.gradle": "rootProject.name='demo'",
			"build.gradle": `plugins { id 'java' }
repositories { mavenCentral() }
dependencies { implementation 'junit:junit:4.13.2' }`,
			"src/main/java/Demo.java": "class Demo { org.junit.Test t; }"}},
	}
	for _, tc := range cases {
		t.Run(tc.profile, func(t *testing.T) {
			t.Setenv("FLOWKERNEL_CACHE_DIR", t.TempDir())
			t.Setenv("FLOWKERNEL_PACKAGE_REPOSITORY", tc.repo)
			dir := t.TempDir()
			for name, data := range tc.files {
				if err := os.MkdirAll(filepath.Dir(filepath.Join(dir, name)), 0700); err != nil {
					t.Fatal(err)
				}
				writeFixture(t, dir, name, data)
			}
			writeFixture(t, dir, workflowFile, fmt.Sprintf("version: 1\nimage: %s\ncache: %s\nsteps:\n  - name: Verify\n    run: |\n      test ! -e /sys/class/net/eth0\n      %s\n      echo passed > result\nartifact: result\n", tc.image, tc.profile, tc.command))
			args := []string{"deps", dir, "--project", "sample", "--branch", "main", "--image", tc.image}
			doctor := func() error { return environmentCommand(append([]string{"doctor"}, args...), io.Discard) }
			if doctor() == nil {
				t.Fatal("unexpected hit")
			}
			if tc.profile == "pip" {
				mirror := t.TempDir()
				t.Setenv("FLOWKERNEL_DEPENDENCY_ROOT", mirror)
				wheels := filepath.Join(mirror, "sample", "pip")
				if err := os.MkdirAll(wheels, 0700); err != nil {
					t.Fatal(err)
				}
				writeFixture(t, wheels, "unrelated-1.0-py3-none-any.whl", "unused")
				if err := environmentCommand(append([]string{"prepare"}, args...), io.Discard); err != nil {
					t.Fatal(err)
				}
				if doctor() != nil {
					t.Fatal("checksum should be valid")
				}
				if err := environmentCommand(append(append([]string{"doctor"}, args...), "--verify"), io.Discard); err == nil {
					t.Fatal("missing dependency was not detected")
				}
			}
			if err := environmentCommand(append(append([]string{"prepare"}, args...), "--download"), os.Stdout); err != nil {
				t.Fatal(err)
			}
			if err := environmentCommand(append(append([]string{"doctor"}, args...), "--verify"), os.Stdout); err != nil {
				t.Fatal(err)
			}
			w, err := loadWorkflow(dir, tc.image)
			if err != nil {
				t.Fatal(err)
			}
			job := &rpc.Assignment{Source: "sample", Branch: "main", ModuleDir: ".", Image: tc.image}
			var log bytes.Buffer
			if err = w.prepareCache(t.Context(), dir, job, &log); err != nil {
				t.Fatal(err)
			}
			dst := filepath.Join(t.TempDir(), "artifact")
			if err = executeDocker(t.Context(), dir, dst, t.TempDir(), w, &log); err != nil {
				t.Fatalf("%v: %s", err, log.String())
			}
			data, err := os.ReadFile(dst)
			if err != nil || string(data) != "passed\n" || !strings.Contains(log.String(), "[cache] source prepared") {
				t.Fatal(log.String())
			}
			writeFixture(t, dir, workflowFile, fmt.Sprintf("version: 1\nimage: %s\ncache: %s\nsteps:\n  - name: Changed\n    run: echo hello\n", tc.image, tc.profile))
			if doctor() == nil {
				t.Fatal("changed workflow reused prepared cache")
			}
		})
	}
}

func fixtureSums(t *testing.T, prefix string) string {
	t.Helper()
	data, err := os.ReadFile("go.sum")
	if err != nil {
		t.Fatal(err)
	}
	var sums string
	for _, line := range strings.Split(string(data), "\n") {
		if strings.HasPrefix(line, prefix) {
			sums += line + "\n"
		}
	}
	if sums == "" {
		t.Fatal("fixture dependency is missing")
	}
	return sums
}
