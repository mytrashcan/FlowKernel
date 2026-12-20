package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"time"
)

func certificateCommand(args []string) error {
	if len(args) < 2 || !regexp.MustCompile("^[A-Za-z0-9_-]{1,48}$").MatchString(args[1]) || args[1] == "alpha" || args[1] == "beta" {
		return errors.New("expected a registered remote worker name")
	}
	if args[0] == "request" && len(args) == 3 {
		return workerRequest(args[1], args[2])
	}
	if args[0] == "issue" && len(args) == 6 {
		pin, err := issueWorker(args[1], args[2], args[3], args[4], args[5], time.Now())
		if err == nil {
			fmt.Println(pin)
		}
		return err
	}
	return errors.New("usage: cert request NAME NEW_DIR | cert issue NAME REGISTRY CSR ISSUER_DIR OUTPUT")
}

func newPEM(path, kind string, data []byte) error {
	file, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	err = pem.Encode(file, &pem.Block{Type: kind, Bytes: data})
	return errors.Join(err, file.Close())
}

func workerRequest(name, dir string) error {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return err
	}
	encoded, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		return err
	}
	identity, err := url.Parse(workerURI + name)
	if err != nil {
		return err
	}
	csr, err := x509.CreateCertificateRequest(rand.Reader, &x509.CertificateRequest{URIs: []*url.URL{identity}}, key)
	if err != nil {
		return err
	}
	if err = os.Mkdir(dir, 0700); err != nil {
		return err
	}
	if err = newPEM(filepath.Join(dir, "worker.key"), "PRIVATE KEY", encoded); err != nil {
		return err
	}
	return newPEM(filepath.Join(dir, "worker.csr"), "CERTIFICATE REQUEST", csr)
}

func enrolled(name, registry string) error {
	raw, err := os.ReadFile(registry)
	if err != nil {
		return err
	}
	var entries []struct {
		Name        string
		Platform    string
		TokenSha256 string
		Sources     []string
		RequireTLS  bool
	}
	if err = json.Unmarshal(raw, &entries); err != nil {
		return err
	}
	matches := 0
	for _, e := range entries {
		if e.Name != name {
			continue
		}
		matches++
		if !e.RequireTLS || len(e.Sources) == 0 || !regexp.MustCompile("^[a-z0-9]+/[a-z0-9]+$").MatchString(e.Platform) || !regexp.MustCompile("^[a-f0-9]{64}$").MatchString(e.TokenSha256) {
			return errors.New("invalid TLS registry entry")
		}
		for _, source := range e.Sources {
			if !regexp.MustCompile("^[a-z][a-z0-9_-]{0,39}$").MatchString(source) {
				return errors.New("invalid project grant")
			}
		}
	}
	if matches != 1 {
		return errors.New("expected exactly one registered TLS worker")
	}
	return nil
}

// Issue offline. Only the public key is copied from the verified request.
func issueWorker(name, registry, request, issuer, output string, now time.Time) (string, error) {
	if err := enrolled(name, registry); err != nil {
		return "", err
	}
	raw, err := os.ReadFile(request)
	if err != nil {
		return "", err
	}
	block, rest := pem.Decode(raw)
	if block == nil || block.Type != "CERTIFICATE REQUEST" || len(rest) != 0 {
		return "", errors.New("invalid CSR")
	}
	csr, err := x509.ParseCertificateRequest(block.Bytes)
	if err != nil || csr.CheckSignature() != nil || len(csr.URIs) != 1 || csr.URIs[0].String() != workerURI+name {
		return "", errors.New("invalid CSR signature or worker identity")
	}
	key, ok := csr.PublicKey.(*ecdsa.PublicKey)
	if !ok || key.Curve != elliptic.P256() {
		return "", errors.New("expected P-256 worker key")
	}
	ca, err := tls.LoadX509KeyPair(filepath.Join(issuer, "ca.pem"), filepath.Join(issuer, "ca.key"))
	if err != nil {
		return "", errors.New("invalid issuer certificate or key")
	}
	deadline := now.Add(7 * 24 * time.Hour)
	if ca.Leaf == nil || !ca.Leaf.IsCA || ca.Leaf.KeyUsage&x509.KeyUsageCertSign == 0 ||
		now.Before(ca.Leaf.NotBefore) || deadline.After(ca.Leaf.NotAfter) {
		return "", errors.New("issuer cannot cover the seven-day certificate lifetime")
	}
	identity, _ := url.Parse(workerURI + name)
	tmpl := &x509.Certificate{
		NotBefore: now.Add(-time.Minute), NotAfter: deadline, URIs: []*url.URL{identity},
		KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth},
		BasicConstraintsValid: true,
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, ca.Leaf, key, ca.PrivateKey)
	if err != nil {
		return "", err
	}
	cert, err := x509.ParseCertificate(der)
	if err != nil {
		return "", err
	}
	if err = newPEM(output, "CERTIFICATE", der); err != nil {
		return "", err
	}
	return fmt.Sprintf("%s %x %x", name, cert.SerialNumber, sha256.Sum256(der)), nil
}
