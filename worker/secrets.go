package main

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os/exec"
	"regexp"
	"time"

	"flowkernel/worker/rpc"
)

var secretName = regexp.MustCompile("^FK_[A-Z][A-Z0-9_]{0,47}$")
var secretValue = regexp.MustCompile("^[ -~]+$")
var unavailable = errors.New("requested project secret unavailable")

type secretValues map[string]string

func (w workflow) requested() ([]string, error) {
	var names []string
	seen := map[string]bool{}
	for _, s := range w.Steps {
		local := map[string]bool{}
		for _, name := range s.Secrets {
			if w.Version != 2 || !secretName.MatchString(name) || local[name] {
				return nil, errors.New("expected distinct FK_ secret names in a version 2 step")
			}
			local[name] = true
			if !seen[name] {
				names = append(names, name)
				seen[name] = true
			}
		}
	}
	if len(names) > 16 {
		return nil, errors.New("at most 16 project secrets per workflow")
	}
	return names, nil
}

func (w *workflow) resolve(ctx context.Context, client rpc.ControlPlaneClient, lease *rpc.Lease) error {
	names, err := w.requested()
	if err != nil || len(names) == 0 {
		return err
	}
	if client == nil {
		return unavailable
	}
	ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	reply, err := client.ResolveSecrets(ctx, &rpc.SecretRequest{Lease: lease, Names: names})
	if err != nil || len(reply.GetValues()) != len(names) {
		return unavailable
	}
	for _, name := range names {
		if value := reply.Values[name]; len(value) < 8 || len(value) > 4096 || !secretValue.MatchString(value) {
			return unavailable
		}
	}
	w.values = reply.Values
	return nil
}

// Only the names appear in Docker arguments. Read literal lines without eval,
// then replace the launcher with the step shell and close its input.
func (w workflow) command(ctx context.Context, container string, s step) *exec.Cmd {
	if len(s.Secrets) == 0 {
		return dockerCLI(ctx, "exec", "--workdir=/tmp/work", container, "/bin/sh", "-ec", s.Run)
	}
	const launcher = `script=$1
shift
for key do
 IFS= read -r value
 export "$key=$value"
done
exec /bin/sh -ec "$script" </dev/null`
	args := []string{"exec", "-i", "--workdir=/tmp/work", container, "/bin/sh", "-ec", launcher, "flowkernel", s.Run}
	cmd := dockerCLI(ctx, append(args, s.Secrets...)...)
	var input bytes.Buffer
	for _, key := range s.Secrets {
		input.WriteString(w.values[key])
		input.WriteByte('\n')
	}
	cmd.Stdin = &input
	return cmd
}

func (v secretValues) contains(data []byte) bool {
	for _, value := range v {
		if bytes.Contains(data, []byte(value)) {
			return true
		}
	}
	return false
}

// Detect literal matches even when a Docker read splits the value.
type checkedOutput struct {
	dst    io.Writer
	values secretValues
	tail   []byte
}

func (o *checkedOutput) Write(p []byte) (int, error) {
	data := append(o.tail, p...)
	if o.values.contains(data) {
		return 0, errors.New("artifact contains a project secret")
	}
	o.tail = append(o.tail[:0], data[max(0, len(data)-4095):]...)
	return o.dst.Write(p)
}
