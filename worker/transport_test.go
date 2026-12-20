package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"fmt"
	"math/big"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestControllerEndpoints(t *testing.T) {
	for _, address := range []string{"", "localhost:9797", "[::1]:9797"} {
		conn, err := connectController("alpha", address, "")
		if err != nil {
			t.Fatal(err)
		}
		conn.Close()
	}
	for _, pair := range [][2]string{{"10.0.0.1:9797", ""}, {"tls://127.0.0.1:9797", ""}, {"127.0.0.1:9797", t.TempDir()}, {"tls://localhost:0", t.TempDir()}, {"tls://bad/path:9831", t.TempDir()}, {"tls://localhost:9831", t.TempDir()}} {
		if conn, err := connectController("test", pair[0], pair[1]); err == nil {
			conn.Close()
			t.Fatal("accepted unsafe endpoint", pair[0])
		}
	}
}

func TestOfflineEnrollment(t *testing.T) {
	dir := t.TempDir()
	worker := filepath.Join(dir, "node")
	path := func(name string) string { return filepath.Join(dir, name) }
	if err := certificateCommand([]string{"request", "alpha", worker}); err == nil {
		t.Fatal("local identity")
	}
	if err := certificateCommand([]string{"request", "satellite", worker}); err != nil {
		t.Fatal(err)
	}
	if err := certificateCommand([]string{"request", "satellite", worker}); err == nil {
		t.Fatal("overwrote key")
	}
	now := time.Now().UTC().Truncate(time.Second)
	ca := &x509.Certificate{SerialNumber: big.NewInt(5), IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign, NotBefore: now.Add(-time.Hour), NotAfter: now.Add(10 * 24 * time.Hour)}
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := x509.CreateCertificate(rand.Reader, ca, ca, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	priv, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	for _, file := range []string{"ca.pem", "node/controllers.pem"} {
		if err := newPEM(path(file), "CERTIFICATE", raw); err != nil {
			t.Fatal(err)
		}
	}
	if err := newPEM(path("ca.key"), "PRIVATE KEY", priv); err != nil {
		t.Fatal(err)
	}
	registry := path("workers.json")
	output := path("node/worker.pem")
	issue := func(at time.Time) (string, error) {
		return issueWorker("satellite", registry, path("node/worker.csr"), dir, output, at)
	}
	entry := fmt.Sprintf(`{"name":"satellite","platform":"linux/arm64","tokenSha256":"%s","sources":["demo"],"requireTls":true}`, strings.Repeat("a", 64))
	for _, rows := range []string{"", entry + "," + entry, strings.Replace(entry, "true", "false", 1), entry} {
		if err := os.WriteFile(registry, []byte("["+rows+"]"), 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := issue(now.Add(5 * 24 * time.Hour)); err == nil {
			t.Fatal("issuer expires too soon")
		}
		if rows != entry {
			if _, err := issue(now); err == nil {
				t.Fatal("invalid registration")
			}
		}
	}
	pin, err := issue(now)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := issue(now); err == nil {
		t.Fatal("overwrote certificate")
	}
	cert, err := tls.LoadX509KeyPair(output, path("node/worker.key"))
	if err != nil {
		t.Fatal(err)
	}
	if pin != fmt.Sprintf("satellite %x %x", cert.Leaf.SerialNumber, sha256.Sum256(cert.Leaf.Raw)) || !cert.Leaf.NotAfter.Equal(now.Add(7*24*time.Hour)) {
		t.Fatal("invalid pin or expiry")
	}
	if conn, err := connectController("other", "tls://localhost:9898", worker); err == nil {
		conn.Close()
		t.Fatal("wrong worker name")
	}
	conn, err := connectController("satellite", "tls://localhost:9898", worker)
	if err != nil {
		t.Fatal(err)
	}
	conn.Close()
}
