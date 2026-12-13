package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"time"

	"flowkernel/worker/rpc"
)

// Drain the stream through its final status before allowing execution. A valid
// tar end marker by itself does not prove that git archive succeeded.
func receiveSource(ctx context.Context, client rpc.ControlPlaneClient, lease *rpc.Lease, temp, work string) error {
	stream, err := client.Snapshot(ctx, lease)
	if err != nil {
		return err
	}
	file, err := os.CreateTemp(temp, "snapshot-")
	if err != nil {
		return err
	}
	defer file.Close()
	total := 0
	for {
		block, err := stream.Recv()
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
		total += len(block.Data)
		if total > 40<<20 {
			return errors.New("source archive exceeds 40 MiB")
		}
		if _, err = file.Write(block.Data); err != nil {
			return err
		}
	}
	if _, err = file.Seek(0, io.SeekStart); err != nil {
		return err
	}
	return snapshot(file, work)
}

type transfer struct {
	client    rpc.ControlPlaneClient
	lease     *rpc.Lease
	dir       string
	logOffset int64
}

func (t *transfer) send(ctx context.Context, name string, kind rpc.UploadChunk_Kind, optional bool) error {
	file, err := os.Open(filepath.Join(t.dir, name))
	if optional && errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer file.Close()
	var offset int64
	if kind == rpc.UploadChunk_LOG {
		offset = t.logOffset
		if _, err = file.Seek(offset, io.SeekStart); err != nil {
			return err
		}
	}
	buf := make([]byte, 256<<10)
	for {
		n, err := file.Read(buf)
		if n > 0 {
			req, cancel := context.WithTimeout(ctx, 5*time.Second)
			ack, sendErr := t.client.Upload(req, &rpc.UploadChunk{Lease: t.lease, Kind: kind, Offset: offset, Data: buf[:n]})
			cancel()
			if sendErr != nil || !ack.GetAccepted() {
				return errors.New("controller rejected build file transfer")
			}
			offset += int64(n)
			if kind == rpc.UploadChunk_LOG {
				t.logOffset = offset
			}
		}
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
	}
}

func remoteBuild(ctx context.Context, client rpc.ControlPlaneClient, a *rpc.Assignment, report *rpc.Report) error {
	base, err := os.MkdirTemp("", "flowkernel-run-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(base)
	ctx, stop := context.WithCancel(ctx)
	defer stop()
	t := transfer{client: client, lease: a.Lease, dir: filepath.Join(base, fmt.Sprint(a.Lease.Id))}
	done := make(chan error, 1)
	go func() { done <- buildIn(ctx, client, a, report, "", base) }()
	ticker := time.NewTicker(500 * time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case <-ticker.C:
			if err := t.send(ctx, "build.log", rpc.UploadChunk_LOG, true); err != nil {
				stop()
				<-done
				return err
			}
		case result := <-done:
			if err := t.send(ctx, "build.log", rpc.UploadChunk_LOG, true); err != nil {
				return err
			}
			if err := t.send(ctx, "steps.json", rpc.UploadChunk_STEPS, true); err != nil {
				return err
			}
			if result != nil || report.ArtifactSize == 0 {
				return result
			}
			name := artifact
			if a.Image != "" {
				name = "artifact.bin"
			}
			return t.send(ctx, name, rpc.UploadChunk_ARTIFACT, false)
		}
	}
}
