package main

import (
	"archive/tar"
	"bytes"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"
)

// Direct mapping bounds committed storage even across worker processes.
// Collisions evict, but only a matching full key may restore an entry.
const cacheLimit = 128 << 20
const cacheSlots = 16

type cacheSlot struct {
	root    string
	key     [32]byte
	project string
	pinned  bool
}

func (s cacheSlot) file() string {
	if s.pinned {
		return filepath.Join(s.root, fmt.Sprintf("fk-prepared-%x.tar", s.key))
	}
	return filepath.Join(s.root, fmt.Sprintf("fk-%02d.tar", int(s.key[0])%cacheSlots))
}

// New entries start with a fixed-width owner record so maintenance can
// attribute a slot without reading the payload. A legacy key still matches
// only the project, branch, workflow, dependencies and image that created it.
const ownerMagic = "FKCACHE2"
const ownerSize = len(ownerMagic) + 40

func ownerRecord(project string) []byte {
	b := make([]byte, ownerSize)
	copy(b, ownerMagic)
	copy(b[len(ownerMagic):], project)
	return b
}

func (s cacheSlot) open() *os.File {
	f, err := os.Open(s.file())
	if err != nil {
		return nil
	}
	var header [64]byte
	hash := sha256.New()
	var owner [ownerSize]byte
	offset := int64(64)
	if _, err = io.ReadFull(f, owner[:]); err == nil && bytes.HasPrefix(owner[:], []byte(ownerMagic)) {
		if !bytes.Equal(owner[:], ownerRecord(s.project)) {
			f.Close()
			return nil
		}
		offset += int64(ownerSize)
		hash.Write(owner[:])
	} else if _, err = f.Seek(0, io.SeekStart); err != nil {
		f.Close()
		return nil
	}
	if _, err = io.ReadFull(f, header[:]); err == nil && bytes.Equal(header[:32], s.key[:]) {
		n, err := io.Copy(hash, io.LimitReader(f, cacheLimit+1))
		if err == nil && n <= cacheLimit && bytes.Equal(hash.Sum(nil), header[32:]) {
			if _, err = f.Seek(offset, io.SeekStart); err == nil {
				return f
			}
		}
	}
	f.Close()
	return nil
}

func (s cacheSlot) stage() (*os.File, error) {
	if err := os.MkdirAll(s.root, 0700); err != nil {
		return nil, err
	}
	// Reap abandoned staging files well after the maximum build deadline.
	items, _ := os.ReadDir(s.root)
	for _, entry := range items {
		if !strings.HasPrefix(entry.Name(), ".fk-stage-") || !entry.Type().IsRegular() {
			continue
		}
		if info, err := entry.Info(); err == nil && time.Since(info.ModTime()) > time.Hour {
			_ = os.Remove(filepath.Join(s.root, entry.Name()))
		}
	}
	return os.CreateTemp(s.root, ".fk-stage-")
}

// Never extract container-controlled files on the host. Canonicalize paths,
// modes and types before passing an archive to a future container.
func (s cacheSlot) encode(dst *os.File, src io.Reader) error {
	owner := ownerRecord(s.project)
	if _, err := dst.Write(owner); err != nil {
		return err
	}
	if _, err := dst.Write(make([]byte, 64)); err != nil {
		return err
	}
	hash := sha256.New()
	hash.Write(owner)
	out := tar.NewWriter(&cacheWriter{dst: io.MultiWriter(dst, hash), left: cacheLimit})
	in := tar.NewReader(io.LimitReader(src, cacheLimit+1))
	count := 0
	for {
		h, err := in.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
		name := strings.TrimPrefix(h.Name, "./")
		if h.Typeflag == tar.TypeDir {
			continue
		}
		if h.Typeflag != tar.TypeReg || path.Clean(name) != name || name == "." || name == ".." ||
			strings.HasPrefix(name, "../") || path.IsAbs(name) || strings.Contains(name, "\\") ||
			len(name) > 512 || count >= 32768 {
			return errors.New("invalid cache entry")
		}
		count++
		if err = out.WriteHeader(&tar.Header{Name: name, Size: h.Size, Mode: 0600 | h.Mode&0100}); err != nil {
			return err
		}
		if _, err = io.Copy(out, in); err != nil {
			return err
		}
	}
	if count == 0 {
		return errors.New("empty cache")
	}
	if err := out.Close(); err != nil {
		return err
	}
	_, err := dst.WriteAt(append(s.key[:], hash.Sum(nil)...), int64(ownerSize))
	return err
}

type cacheWriter struct {
	dst  io.Writer
	left int
}

func (w *cacheWriter) Write(p []byte) (int, error) {
	if len(p) > w.left {
		return 0, errors.New("cache exceeds 128 MiB")
	}
	w.left -= len(p)
	return w.dst.Write(p)
}
