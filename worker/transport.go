package main

import (
	"crypto/tls"
	"crypto/x509"
	"errors"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials"
	"google.golang.org/grpc/credentials/insecure"
)

const workerURI = "urn:flowkernel:worker:"

func connectController(name, address, dir string) (*grpc.ClientConn, error) {
	target, direct := strings.CutPrefix(address, "tls://")
	if direct != (dir != "") {
		return nil, errors.New("tls:// endpoint and FLOWKERNEL_WORKER_TLS must be configured together")
	}
	if !direct {
		if address == "" {
			address = "127.0.0.1:9797"
		}
		if strings.HasPrefix(address, "localhost:") {
			address = "127.0.0.1:" + strings.TrimPrefix(address, "localhost:")
		}
		endpoint, err := netip.ParseAddrPort(address)
		if err != nil || !endpoint.Addr().IsLoopback() || endpoint.Port() == 0 {
			return nil, errors.New("use a loopback IP and port for the controller or SSH tunnel")
		}
		return grpc.NewClient(address, grpc.WithTransportCredentials(insecure.NewCredentials()))
	}
	host, port, err := net.SplitHostPort(target)
	number, parseErr := strconv.ParseUint(port, 10, 16)
	if err != nil || host == "" || strings.ContainsAny(host, "/@?#% \\") || parseErr != nil || number == 0 {
		return nil, errors.New("invalid TLS endpoint")
	}
	pem, err := os.ReadFile(filepath.Join(dir, "controllers.pem"))
	roots := x509.NewCertPool()
	if err != nil || !roots.AppendCertsFromPEM(pem) {
		return nil, errors.New("invalid controller trust bundle")
	}
	pair, err := tls.LoadX509KeyPair(filepath.Join(dir, "worker.pem"), filepath.Join(dir, "worker.key"))
	if err != nil {
		return nil, errors.New("invalid worker certificate or key")
	}
	leaf := pair.Leaf
	now := time.Now()
	if leaf == nil || leaf.IsCA || len(leaf.URIs) != 1 || leaf.URIs[0].String() != workerURI+name ||
		now.Before(leaf.NotBefore) || now.After(leaf.NotAfter) {
		return nil, errors.New("worker certificate identity or validity mismatch")
	}
	creds := credentials.NewTLS(&tls.Config{MinVersion: tls.VersionTLS12, ServerName: host, RootCAs: roots, Certificates: []tls.Certificate{pair}})
	return grpc.NewClient("passthrough:///"+target, grpc.WithTransportCredentials(creds))
}
