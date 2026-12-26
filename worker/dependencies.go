package main

import (
	"archive/tar"
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"

	"flowkernel/worker/rpc"
)

// Preparation is a local operator action. Assignments never carry a package
// source, network, or permission to write prepared entries.
type dependencyPlan struct {
	work     string
	job      rpc.Assignment
	download bool
}

func dependencies(args []string, out io.Writer) error {
	const usage = "usage: worker doctor|prepare deps DIR --project ID --branch REF --image REF [--module PATH] [--download for prepare | --verify for doctor]"
	if len(args) < 3 || args[2] == "" || (args[0] != "doctor" && args[0] != "prepare") {
		return errors.New(usage)
	}
	p := dependencyPlan{work: args[2]}
	f := flag.NewFlagSet("deps", flag.ContinueOnError)
	f.SetOutput(io.Discard)
	f.StringVar(&p.job.Source, "project", "", "")
	f.StringVar(&p.job.Branch, "branch", "", "")
	f.StringVar(&p.job.Image, "image", "", "")
	f.StringVar(&p.job.ModuleDir, "module", ".", "")
	var verify bool
	if args[0] == "doctor" {
		f.BoolVar(&verify, "verify", false, "")
	}
	if args[0] == "prepare" {
		f.BoolVar(&p.download, "download", false, "")
	}
	if f.Parse(args[3:]) != nil || f.NArg() != 0 || !sourcePattern.MatchString(p.job.Source) || p.job.Image == "" ||
		strings.TrimSpace(p.job.Branch) == "" || strings.ContainsAny(p.job.Branch, "\r\n\x00") ||
		(p.job.ModuleDir != "." && (!modulePattern.MatchString(p.job.ModuleDir) || strings.Contains(p.job.ModuleDir, ".."))) {
		return errors.New(usage)
	}
	if _, err := cacheRoot(); err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
	defer cancel()
	if err := checkModule(p.work); err != nil {
		return err
	}
	w, err := loadWorkflow(p.work, p.job.Image)
	if err != nil {
		return err
	}
	if w.Cache == "" {
		return errors.New("set cache in the reviewed workflow before preparing dependencies")
	}
	if err = w.prepareCache(ctx, p.work, &p.job, out); err != nil {
		return err
	}
	c := w.cache
	fmt.Fprintf(out, "project=%s profile=%s image=%s key=%x\n", p.job.Source, w.Cache, c.image, c.slot.key)
	if args[0] == "doctor" {
		file, origin := c.open()
		if file == nil {
			return errors.New("no intact matching dependency cache; run worker prepare deps on this worker")
		}
		file.Close()
		fmt.Fprintln(out, "Verified cache checksum and scope:", origin)
		if verify {
			return verifyPackages(ctx, p.work, w, out)
		}
		return nil
	}
	if p.download {
		err = p.fetch(ctx, w)
	} else {
		err = importPackages(c.prepared, w.Cache)
	}
	if err != nil {
		return err
	}
	fmt.Fprintln(out, "Prepared the offline dependency cache")
	return nil
}

func checkModule(dir string) error {
	var total int64
	return filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			if d.Name() == ".git" {
				return errors.New("use a clean module snapshot without .git (git archive)")
			}
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() || d.Name() == ".git" {
			return errors.New("use a clean module snapshot containing only regular files")
		}
		total += info.Size()
		if total > 32<<20 {
			return errors.New("snapshot exceeds 32 MiB")
		}
		return nil
	})
}

// Import only from an operator-owned repository. The snapshot never supplies
// a host path. The archive uses the same size, type and path checks as saves.
var packageDirs = map[string]string{"npm": "npm", "pip": "wheels", "maven": "repository", "gradle": "gradle", "go": "mod", "cargo": "cargo"}

func importPackages(slot cacheSlot, profile string) error {
	root := os.Getenv("FLOWKERNEL_DEPENDENCY_ROOT")
	if !filepath.IsAbs(root) {
		return errors.New("set FLOWKERNEL_DEPENDENCY_ROOT to an approved absolute directory or explicitly request --download")
	}
	dir := root
	for _, part := range []string{slot.project, profile} {
		dir = filepath.Join(dir, part)
		d, err := os.Lstat(dir)
		if err != nil || !d.IsDir() {
			return fmt.Errorf("expected a local dependency directory at %s", dir)
		}
	}
	source, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer source.Close()
	// A pipe bounds memory even when the approved directory exceeds the quota.
	reader, writer := io.Pipe()
	done := make(chan error, 1)
	go func() {
		tw := tar.NewWriter(writer)
		err := fs.WalkDir(source.FS(), ".", func(name string, d fs.DirEntry, err error) error {
			if err != nil || d.IsDir() {
				return err
			}
			info, err := d.Info()
			if err != nil {
				return err
			}
			if !info.Mode().IsRegular() || info.Size() > cacheLimit {
				return errors.New("invalid dependency file")
			}
			if profile == "pip" && !strings.HasSuffix(name, ".whl") {
				return errors.New("pip imports require a directory containing wheels only")
			}
			file, err := source.Open(name)
			if err != nil {
				return err
			}
			defer file.Close()
			h := &tar.Header{Name: packageDirs[profile] + "/" + name, Size: info.Size(), Mode: int64(info.Mode().Perm())}
			if err = tw.WriteHeader(h); err != nil {
				return err
			}
			_, err = io.Copy(tw, file)
			return err
		})
		err = errors.Join(err, tw.Close())
		writer.CloseWithError(err)
		done <- err
	}()
	return slot.receive(reader, func() error { return <-done })
}

// The producer must finish successfully before a staged tar can replace a
// valid cache. A tar end marker alone is insufficient.
func (s cacheSlot) receive(src io.ReadCloser, wait func() error) error {
	f, err := s.stage()
	if err == nil {
		defer os.Remove(f.Name())
		err = errors.Join(s.encode(f, src), f.Close())
		if err == nil {
			_, err = io.Copy(io.Discard, src)
		}
	}
	src.Close()
	if err = errors.Join(err, wait()); err != nil {
		return err
	}
	return s.publish(f.Name())
}
