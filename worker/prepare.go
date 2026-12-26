package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"
)

// These commands are deliberately outside serve. Only a host operator chooses
// a networked preparation step. Never accept a pull request from an assignment.
func environmentCommand(args []string, out io.Writer) error {
	if len(args) > 0 && args[0] == "cache" {
		return manageCache(args[1:], out)
	}
	if len(args) > 1 && args[1] == "deps" {
		return dependencies(args, out)
	}
	const usage = "usage: worker doctor|prepare image REF, worker doctor|prepare|benchmark go DIR [--download for prepare only], worker doctor|prepare deps, worker cache list|clear PROJECT"
	if len(args) < 3 {
		return errors.New(usage)
	}
	action, kind, target := args[0], args[1], args[2]
	download := len(args) == 4 && args[3] == "--download" && action == "prepare" && kind == "go"
	if len(args) != 3 && !download || target == "" {
		return errors.New(usage)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
	defer cancel()
	switch kind {
	case "image":
		if action != "doctor" && action != "prepare" {
			return errors.New(usage)
		}
		return prepareImage(ctx, target, action == "prepare", out)
	case "go":
		if action != "doctor" && action != "prepare" && action != "benchmark" {
			return errors.New(usage)
		}
		return prepareGo(ctx, target, action, download, out)
	default:
		return errors.New(usage)
	}
}

func localImage(ctx context.Context, ref string) (string, error) {
	raw, err := dockerCLI(ctx, "image", "inspect", "--format", "{{.Id}}", ref).Output()
	id := strings.TrimSpace(string(raw))
	if err != nil || !imageDigest.MatchString(id) {
		return "", errors.New("cannot identify local cache image")
	}
	return id, nil
}

func prepareImage(ctx context.Context, ref string, pull bool, out io.Writer) error {
	if len(ref) > 255 || !imageRef.MatchString(ref) {
		return errors.New("invalid Docker image reference")
	}
	if err := dockerCLI(ctx, "version", "--format", "{{.Server.Version}}").Run(); err != nil {
		return fmt.Errorf("Docker unavailable: check the CLI, daemon and worker permissions: %w", err)
	}
	id, err := localImage(ctx, ref)
	if err != nil {
		if !pull {
			return fmt.Errorf("image %s unavailable locally; run worker prepare image %s on this host", ref, ref)
		}
		if err := dockerCLI(ctx, "pull", ref).Run(); err != nil {
			return fmt.Errorf("could not pull %s: check registry access and platform: %w", ref, err)
		}
		id, err = localImage(ctx, ref)
		if err != nil {
			return err
		}
		fmt.Fprintln(out, "Pulled missing image")
	}
	fmt.Fprintf(out, "Local image %s %s\n", ref, id)
	return nil
}
