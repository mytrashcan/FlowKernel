package main

import (
	"context"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"testing"
)

func TestTransferRetry(t *testing.T) {
	for _, tc := range []struct {
		code     codes.Code
		attempts int
	}{
		{codes.Unavailable, 3}, {codes.DeadlineExceeded, 3},
		{codes.PermissionDenied, 1}, {codes.InvalidArgument, 1},
	} {
		calls := 0
		err := retryTransfer(context.Background(), func(context.Context) error {
			calls++
			if calls == 3 {
				return nil
			}
			return status.Error(tc.code, "test")
		})
		if calls != tc.attempts || (err == nil) != (calls == 3) {
			t.Fatalf("%v: calls=%d error=%v", tc.code, calls, err)
		}
	}
}
