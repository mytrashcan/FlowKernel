package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"regexp"
	"strings"
)

type registration struct {
	Name        string   `json:"name"`
	Platform    string   `json:"platform"`
	TokenSHA256 string   `json:"tokenSha256"`
	Sources     []string `json:"sources"`
	RequireTLS  bool     `json:"requireTls,omitempty"`
}

var (
	workerName     = regexp.MustCompile("^[a-zA-Z0-9_-]{1,48}$")
	workerPlatform = regexp.MustCompile("^[a-z0-9]+/[a-z0-9]+$")
	tokenDigest    = regexp.MustCompile("^[a-f0-9]{64}$")
)

func validateRegistry(entries []registration) error {
	names := map[string]bool{"alpha": true, "beta": true}
	hashes := make(map[string]bool)
	for _, e := range entries {
		if !workerName.MatchString(e.Name) || names[e.Name] {
			return errors.New("invalid, reserved or duplicate worker name")
		}
		if !workerPlatform.MatchString(e.Platform) || len(e.Platform) > 80 {
			return errors.New("invalid worker platform")
		}
		if !tokenDigest.MatchString(e.TokenSHA256) || hashes[e.TokenSHA256] {
			return errors.New("invalid or duplicate token digest")
		}
		if len(e.Sources) == 0 {
			return errors.New("expected at least one project grant")
		}
		for _, source := range e.Sources {
			if !sourcePattern.MatchString(source) {
				return errors.New("invalid project grant")
			}
		}
		names[e.Name] = true
		hashes[e.TokenSHA256] = true
	}
	return nil
}

// Reject duplicate or case-folded fields before Go's permissive JSON decoding
// can silently turn an ambiguous transport policy into a different registry.
func (r *registration) UnmarshalJSON(data []byte) error {
	dec := json.NewDecoder(bytes.NewReader(data))
	if tok, err := dec.Token(); err != nil || tok != json.Delim('{') {
		return errors.New("expected worker object")
	}
	fields := map[string]any{"name": &r.Name, "platform": &r.Platform, "tokenSha256": &r.TokenSHA256, "sources": &r.Sources, "requireTls": &r.RequireTLS}
	for dec.More() {
		key, err := dec.Token()
		if err != nil {
			return err
		}
		field, ok := key.(string)
		if !ok || fields[field] == nil {
			return errors.New("unknown or duplicate registry field")
		}
		var value json.RawMessage
		if err := dec.Decode(&value); err != nil || string(value) == "null" || json.Unmarshal(value, fields[field]) != nil {
			return errors.New("invalid registry field type")
		}
		delete(fields, field)
	}
	_, err := dec.Token()
	return err
}

func readRegistry(path string) ([]registration, error) {
	file, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	decoder := json.NewDecoder(file)
	var entries []registration
	if decoder.Decode(&entries) != nil || entries == nil || decoder.Decode(new(any)) != io.EOF {
		return nil, errors.New("invalid worker registry JSON")
	}
	return entries, validateRegistry(entries)
}

func enrolled(name, registry string) error {
	entries, err := readRegistry(registry)
	if err != nil {
		return err
	}
	for _, e := range entries {
		if e.Name == name && e.RequireTLS {
			return nil
		}
	}
	return errors.New("expected a registered TLS worker")
}

const registryUsage = `usage: registry list INPUT
       registry add INPUT OUTPUT NAME PLATFORM SHA256 ssh|mtls PROJECT...
       registry remove INPUT OUTPUT NAME
Use - as INPUT for the first add. OUTPUT must be a new file.`

func registryCommand(args []string) error {
	if len(args) < 2 {
		return errors.New(registryUsage)
	}
	operation, path := args[0], args[1]
	var entries []registration
	if operation != "add" || path != "-" {
		var err error
		entries, err = readRegistry(path)
		if err != nil {
			return err
		}
	}
	switch operation {
	case "list":
		if len(args) != 2 {
			return errors.New(registryUsage)
		}
		for _, entry := range entries {
			mode := "ssh"
			if entry.RequireTLS {
				mode = "mtls"
			}
			fmt.Printf("%s\t%s\t%s\t%s\n", entry.Name, entry.Platform, mode, strings.Join(entry.Sources, ","))
		}
		return nil
	case "add":
		if len(args) < 8 || (args[6] != "ssh" && args[6] != "mtls") {
			return errors.New(registryUsage)
		}
		entries = append(entries, registration{Name: args[3], Platform: args[4], TokenSHA256: args[5], RequireTLS: args[6] == "mtls", Sources: args[7:]})
	case "remove":
		if len(args) != 4 {
			return errors.New(registryUsage)
		}
		kept := make([]registration, 0, len(entries))
		for _, entry := range entries {
			if entry.Name != args[3] {
				kept = append(kept, entry)
			}
		}
		if len(kept) == len(entries) {
			return errors.New("worker not found")
		}
		entries = kept
	default:
		return errors.New(registryUsage)
	}
	if err := validateRegistry(entries); err != nil {
		return err
	}
	file, err := os.OpenFile(args[2], os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	encoder := json.NewEncoder(file)
	encoder.SetIndent("", "  ")
	err = encoder.Encode(entries)
	return errors.Join(err, file.Close())
}
