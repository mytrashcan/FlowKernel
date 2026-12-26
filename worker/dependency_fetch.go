package main

import (
	"archive/tar"
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"
)

// This opt-in path is only for reviewed projects and an operator-managed
// Docker network with egress policies. Build tools can evaluate project code.
const gradleResolution = `allprojects {
    tasks.register("flowkernelResolve") {
        doLast {
            configurations.findAll { it.canBeResolved }.each { it.resolve() }
        }
    }
}`

var packageFetch = map[string]string{
	"npm": `test -f package-lock.json || test -f npm-shrinkwrap.json
npm ci --registry="$FK_REPO" --ignore-scripts --no-audit --no-fund
rm -rf /tmp/fk-cache/npm/_logs`,
	"pip": `unset PIP_NO_INDEX PIP_FIND_LINKS
python -m pip download --index-url "$FK_REPO" --only-binary=:all: --dest /tmp/fk-cache/wheels -r requirements.txt`,
	"go": `GOWORK=off GOTOOLCHAIN=local GOPROXY="$FK_REPO" go mod download
rm -rf /tmp/fk-cache/build`,
	"maven": `printf '<settings><mirrors><mirror><id>approved</id><url>%s</url><mirrorOf>*</mirrorOf></mirror></mirrors></settings>' "$FK_REPO" > /tmp/settings.xml
mvn -B -s /tmp/settings.xml dependency:go-offline
find /tmp/fk-cache/repository -name _remote.repositories -delete`,
	"gradle": `cat > /tmp/repos.gradle <<'GRADLE'
def approved = System.getenv("FK_REPO")
beforeSettings { settings ->
    settings.pluginManagement.repositories { maven { url = approved } }
}
allprojects {
    repositories { maven { url = approved } }
}
` + gradleResolution + `
GRADLE
gradle --no-daemon -I /tmp/repos.gradle flowkernelResolve
cd /tmp/fk-cache/gradle
rm -rf daemon native notifications workers
find . -name '*.lock' -delete`,
}

var prepNetwork = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$`)
var repositoryPath = regexp.MustCompile(`^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?(/[A-Za-z0-9._~/-]*)?$`)

func fetchArgs(w workflow, name, network, repo string) ([]string, error) {
	script, ok := packageFetch[w.Cache]
	if !ok {
		return nil, errors.New("profile requires an offline package import")
	}
	if !prepNetwork.MatchString(network) || network == "host" || network == "bridge" || network == "none" || network == "default" {
		return nil, errors.New("set FLOWKERNEL_PREP_NETWORK to a dedicated, egress-filtered Docker network")
	}
	u, err := url.Parse(repo)
	if err != nil || !repositoryPath.MatchString(repo) || u.Hostname() == "" {
		return nil, errors.New("set FLOWKERNEL_PACKAGE_REPOSITORY to an approved HTTPS repository without credentials or query parameters")
	}
	args := w.limits(name)
	for i, v := range args {
		if v == "--network=none" {
			args[i] = "--network=" + network
		}
	}
	const setup = `mkdir -p "$HOME" /tmp/work /tmp/fk-cache
cd /tmp/work
tar -xf -
{
`
	const finish = `
} >/dev/null
exec tar -cf - -C /tmp/fk-cache .`
	return append(args, "--env=FK_REPO="+repo, "--interactive", w.cache.image, "-ec", "exec timeout -s KILL 1800 /bin/sh -ec \"$1\"", "flowkernel", setup+script+finish), nil
}

func (p *dependencyPlan) fetch(ctx context.Context, w workflow) error {
	name := "flowkernel-prepare-" + strings.ToLower(rand.Text())
	args, err := fetchArgs(w, name, os.Getenv("FLOWKERNEL_PREP_NETWORK"), os.Getenv("FLOWKERNEL_PACKAGE_REPOSITORY"))
	if err != nil {
		return err
	}
	input, err := os.CreateTemp("", "fk-deps-*.tar")
	if err != nil {
		return err
	}
	defer os.Remove(input.Name())
	defer input.Close()
	tw := tar.NewWriter(input)
	if err = tw.AddFS(os.DirFS(p.work)); err != nil {
		return err
	}
	if err = tw.Close(); err != nil {
		return err
	}
	if _, err = input.Seek(0, io.SeekStart); err != nil {
		return err
	}
	cmd := dockerCLI(ctx, args...)
	cmd.Stdin = input
	pipe, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err = cmd.Start(); err != nil {
		return err
	}
	defer func() {
		cleanup, cancel := context.WithTimeout(context.Background(), 8*time.Second)
		defer cancel()
		_ = dockerCLI(cleanup, "rm", "--force", name).Run()
	}()
	if err = w.cache.prepared.receive(pipe, cmd.Wait); err != nil {
		return fmt.Errorf("%s preparation failed; check image tools, reviewed inputs, registry access and cache limits: %w", w.Cache, err)
	}
	return nil
}
