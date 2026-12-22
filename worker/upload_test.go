package main

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"flowkernel/worker/rpc"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

type uploadRecorder struct {
	rpc.ControlPlaneClient
	advertised uint32
	sizes      []int
	received   []byte
	lost       bool
}

func (r *uploadRecorder) Upload(_ context.Context, c *rpc.UploadChunk, _ ...grpc.CallOption) (*rpc.Ack, error) {
	r.sizes = append(r.sizes, len(c.Data))
	if int64(len(r.received)) == c.Offset {
		r.received = append(r.received, c.Data...)
		if len(c.Data) == maxArtifactChunk && !r.lost {
			r.lost = true
			return nil, status.Error(codes.Unavailable, "lost acknowledgement")
		}
	} else if c.Offset < 0 || c.Offset > int64(len(r.received)) || !bytes.Equal(r.received[c.Offset:], c.Data) {
		return nil, status.Error(codes.InvalidArgument, "different retry or offset gap")
	}
	return &rpc.Ack{Accepted: true, ArtifactChunkBytes: r.advertised}, nil
}

func TestUploadNegotiation(t *testing.T) {
	dir := t.TempDir()
	data := bytes.Repeat([]byte("0123456789abcdefg"), 80000)
	if err := os.WriteFile(filepath.Join(dir, "artifact"), data, 0600); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name       string
		advertised uint32
		sizes      []int
	}{
		{"legacy", 0, []int{defaultChunk, defaultChunk, defaultChunk, defaultChunk, defaultChunk, len(data) - 5*defaultChunk}},
		{"large-retry", maxArtifactChunk, []int{defaultChunk, maxArtifactChunk, maxArtifactChunk, len(data) - defaultChunk - maxArtifactChunk}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			recorder := &uploadRecorder{advertised: tc.advertised}
			upload := transfer{dir: dir, client: recorder}
			if err := upload.send(context.Background(), "artifact", rpc.UploadChunk_ARTIFACT, false); err != nil {
				t.Fatal(err)
			}
			if !slices.Equal(tc.sizes, recorder.sizes) || !bytes.Equal(data, recorder.received) {
				t.Fatalf("unexpected writes: %v", recorder.sizes)
			}
		})
	}
}

func TestChunkSizeBackoff(t *testing.T) {
	for _, tc := range []struct {
		current    int
		advertised uint32
		elapsed    time.Duration
		want       int
	}{
		{defaultChunk, maxArtifactChunk, 750 * time.Millisecond, defaultChunk},
		{defaultChunk, 2 * maxArtifactChunk, time.Millisecond, maxArtifactChunk},
		{maxArtifactChunk, maxArtifactChunk, time.Second, maxArtifactChunk},
		{maxArtifactChunk, maxArtifactChunk, 3 * time.Second, defaultChunk},
		{maxArtifactChunk, 0, time.Millisecond, defaultChunk},
	} {
		if got := nextArtifactChunk(tc.current, tc.advertised, tc.elapsed); got != tc.want {
			t.Errorf("%+v: got %d", tc, got)
		}
	}
}
