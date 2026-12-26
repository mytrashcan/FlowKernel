package main

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

var cacheFile = regexp.MustCompile(`^fk-(0[0-9]|1[0-5]|prepared-[a-f0-9]{64})\.tar$`)

func cacheRoot() (string, error) {
	root := os.Getenv("FLOWKERNEL_CACHE_DIR")
	if !filepath.IsAbs(root) {
		return "", errors.New("set FLOWKERNEL_CACHE_DIR to a private absolute path")
	}
	return root, nil
}

// Serialize only the short commit and removal operations across worker
// processes. Readers keep their open file and never see staging files.
func withCacheLock(root string, fn func() error) error {
	lock := filepath.Join(root, ".fk-publish")
	if err := os.Mkdir(lock, 0700); err != nil {
		if errors.Is(err, os.ErrExist) {
			return fmt.Errorf("cache busy: %w", err)
		}
		return fmt.Errorf("cannot lock cache: %w", err)
	}
	defer os.Remove(lock)
	return fn()
}

func (s cacheSlot) publish(stage string) error {
	return withCacheLock(s.root, func() error {
		if s.pinned {
			if _, err := os.Lstat(s.file()); os.IsNotExist(err) {
				count := 0
				err := visitCache(s.root, s.project, func(_ string, _ int64, pinned bool) error {
					if pinned {
						count++
					}
					return nil
				})
				if err != nil {
					return err
				}
				if count >= cacheSlots {
					return errors.New("project has 16 prepared entries; review and clear unused entries first")
				}
			} else if err != nil {
				return err
			}
		}
		return os.Rename(stage, s.file())
	})
}

func visitCache(root, project string, visit func(string, int64, bool) error) error {
	entries, err := os.ReadDir(root)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if !cacheFile.MatchString(entry.Name()) || !entry.Type().IsRegular() {
			continue
		}
		path := filepath.Join(root, entry.Name())
		f, err := os.Open(path)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return err
		}
		var header [ownerSize]byte
		_, readErr := io.ReadFull(f, header[:])
		info, err := f.Stat()
		f.Close()
		if err != nil {
			return err
		}
		if readErr != nil || !bytes.Equal(header[:], ownerRecord(project)) {
			continue
		}
		if err := visit(path, info.Size(), strings.HasPrefix(entry.Name(), "fk-prepared-")); err != nil {
			return err
		}
	}
	return nil
}

func manageCache(args []string, out io.Writer) error {
	const usage = "usage: worker cache list PROJECT | worker cache clear PROJECT --confirm"
	clear := len(args) == 3 && args[0] == "clear" && args[2] == "--confirm"
	if (!clear && (len(args) != 2 || args[0] != "list")) || !sourcePattern.MatchString(args[1]) {
		return errors.New(usage)
	}
	root, err := cacheRoot()
	if err != nil {
		return err
	}
	project := args[1]
	var total int64
	count := 0
	scan := func() error {
		return visitCache(root, project, func(path string, size int64, pinned bool) error {
			if clear {
				if err := os.Remove(path); err != nil {
					return err
				}
			}
			total += size
			count++
			fmt.Fprintf(out, "%s bytes=%d prepared=%t\n", filepath.Base(path), size, pinned)
			return nil
		})
	}
	if clear {
		// A fresh worker has no entries and needs no lock directory.
		if _, statErr := os.Stat(root); !errors.Is(statErr, os.ErrNotExist) {
			err = withCacheLock(root, scan)
		}
	} else {
		err = scan()
	}
	if err == nil {
		fmt.Fprintf(out, "project=%s entries=%d bytes=%d cleared=%t\n", project, count, total, clear)
	}
	return err
}
