package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log"
	"os"
	"os/exec"
	"runtime"
	"runtime/metrics"
	"sync/atomic"
	"time"

	"flowkernel/worker/rpc"
	"google.golang.org/grpc"
	"google.golang.org/grpc/metadata"
)

func workerStats() *rpc.WorkerStats {
	samples := []metrics.Sample{{Name: "/memory/classes/heap/objects:bytes"}}
	metrics.Read(samples)
	return &rpc.WorkerStats{GoMaxProcs: int32(runtime.GOMAXPROCS(0)), HeapBytes: int64(samples[0].Value.Uint64()), Goroutines: int32(runtime.NumGoroutine())}
}

// Never mutate the lease shared by concurrent snapshot and upload calls.
func heartbeatLease(lease *rpc.Lease) *rpc.Lease {
	return &rpc.Lease{Worker: lease.Worker, Id: lease.Id, Token: lease.Token, Stats: workerStats()}
}

// Sample outside the poll loop. A slow Docker daemon must not delay leases.
func monitorEnvironment(ctx context.Context, sample *atomic.Pointer[rpc.BuildEnvironment]) {
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	for {
		_, goErr := exec.LookPath("go")
		_, cacheErr := cacheRoot()
		probe, cancel := context.WithTimeout(ctx, 2*time.Second)
		dockerErr := dockerCLI(probe, "version", "--format", "{{.Server.Version}}").Run()
		cancel()
		sample.Store(&rpc.BuildEnvironment{GoInstalled: goErr == nil, DockerReachable: dockerErr == nil, CacheConfigured: cacheErr == nil})
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func agent(name string) error {
	token := os.Getenv("FLOWKERNEL_TOKEN")
	if len(token) < 32 {
		return errors.New("missing worker credential")
	}
	conn, err := connectController(name, os.Getenv("FLOWKERNEL_GRPC"), os.Getenv("FLOWKERNEL_WORKER_TLS"))
	if err != nil {
		return err
	}
	defer conn.Close()
	client := rpc.NewControlPlaneClient(conn)
	ctx := metadata.AppendToOutgoingContext(context.Background(), "authorization", "Bearer "+token)
	monitor, stopMonitor := context.WithCancel(context.Background())
	defer stopMonitor()
	var sample atomic.Pointer[rpc.BuildEnvironment]
	go monitorEnvironment(monitor, &sample)
	lastContact := time.Now()
	idle := 500 * time.Millisecond
	node := &rpc.Node{Name: name, Platform: runtime.GOOS + "/" + runtime.GOARCH}
	for {
		req, cancel := context.WithTimeout(ctx, 2*time.Second)
		node.Stats = workerStats()
		node.Environment = sample.Load()
		a, err := client.Poll(req, node, grpc.WaitForReady(true))
		cancel()
		if err != nil {
			if os.Getenv("FLOWKERNEL_LOCAL") == "true" && time.Since(lastContact) > 15*time.Second {
				return errors.New("local coordinator disconnected")
			}
			log.Printf("poll: %v", err)
			time.Sleep(time.Second)
			continue
		}
		lastContact = time.Now()
		if a.Lease == nil {
			time.Sleep(idle)
			idle = min(500*time.Millisecond, idle*2)
			continue
		}
		idle = 25 * time.Millisecond
		report := execute(ctx, client, a)
		if report == nil {
			continue
		}
		for attempt := 0; attempt < 3; attempt++ {
			req, cancel := context.WithTimeout(ctx, time.Second)
			ack, err := client.Complete(req, report, grpc.WaitForReady(true))
			cancel()
			if err == nil {
				log.Printf("run=%d accepted=%t", a.Lease.Id, ack.Accepted)
				break
			}
			log.Printf("report: %v", err)
			time.Sleep(250 * time.Millisecond)
		}
	}
}

func execute(ctx context.Context, client rpc.ControlPlaneClient, a *rpc.Assignment) *rpc.Report {
	if a.Job == "worker-ci" {
		return runBuild(ctx, client, a)
	}
	start := time.Now()
	runCtx, stop := context.WithTimeout(ctx, time.Duration(a.TimeoutMs)*time.Millisecond)
	defer stop()
	report := &rpc.Report{Lease: a.Lease}
	if a.Job == "serve" {
		report.ExitCode = 2
		return report
	}
	exe, err := os.Executable()
	if err != nil {
		report.ExitCode = 1
		report.Output = "worker executable unavailable"
		return report
	}
	cmd := exec.CommandContext(runCtx, exe, a.Job)
	cmd.Env = []string{"SystemRoot=" + os.Getenv("SystemRoot")}
	var output bytes.Buffer
	cmd.Stdout = &output
	cmd.Stderr = &output
	done := make(chan error, 1)
	go func() { done <- cmd.Run() }()
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for {
		select {
		case err := <-done:
			report.ElapsedMs = time.Since(start).Milliseconds()
			report.TimedOut = errors.Is(runCtx.Err(), context.DeadlineExceeded)
			if err != nil {
				report.ExitCode = 1
				if cmd.ProcessState != nil {
					report.ExitCode = int32(cmd.ProcessState.ExitCode())
				}
			}
			report.Output = fmt.Sprintf("%.4000s", output.String())
			return report
		case <-ticker.C:
			req, cancel := context.WithTimeout(ctx, 700*time.Millisecond)
			ack, err := client.Heartbeat(req, heartbeatLease(a.Lease))
			cancel()
			if err == nil && !ack.Accepted {
				stop()
				<-done
				return nil
			}
		}
	}
}
