package browser

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

// ConfigFile is the file in the extension folder that tells the extension where this server is and the key to connect
// with; the extension reads it on every (re)connect.
const ConfigFile = "loop-now.json"

// Folder is the extension copy the person loads in Chrome.
type Folder struct {
	Path    string // empty when this build has no extension
	Key     string
	Version string
}

type folderConfig struct {
	Server string `json:"server"`
	Key    string `json:"key"`
}

type manifest struct {
	Version string `json:"version"`
}

func manifestVersion(dir string) (string, error) {
	b, err := os.ReadFile(filepath.Join(dir, "manifest.json"))
	if err != nil {
		return "", err
	}
	var m manifest
	if err := json.Unmarshal(b, &m); err != nil {
		return "", err
	}
	if m.Version == "" {
		return "", errors.New("manifest.json has no version")
	}
	return m.Version, nil
}

// buildOf is the build id the extension's build wrote (BuildFile); empty when there is none.
func buildOf(dir string) string {
	b, err := os.ReadFile(filepath.Join(dir, BuildFile))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(b))
}

// BuildFile names the extension build in its folder; the running extension compares it with its own and reloads itself
// when Loop Now replaced the folder.
const BuildFile = "build-id.txt"

// PrepareFolder keeps the extension the person loads at dst: a copy of the bundled extension at src, refreshed when
// src has another version or build, with ConfigFile pointing at server (written every start, as the port may change) and a
// key kept across copies. With no extension at src (a build without it) it returns an empty Folder and touches
// nothing.
func PrepareFolder(src, dst, server string) (Folder, error) {
	if src == "" {
		return Folder{}, nil
	}
	version, err := manifestVersion(src)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return Folder{}, nil
		}
		return Folder{}, fmt.Errorf("read the bundled browser extension: %w", err)
	}
	key := ""
	if b, err := os.ReadFile(filepath.Join(dst, ConfigFile)); err == nil {
		var c folderConfig
		if json.Unmarshal(b, &c) == nil && len(c.Key) >= 32 {
			key = c.Key
		}
	}
	if key == "" {
		var raw [32]byte
		if _, err := rand.Read(raw[:]); err != nil {
			return Folder{}, err
		}
		key = base64.RawURLEncoding.EncodeToString(raw[:])
	}
	if have, err := manifestVersion(dst); err != nil || have != version || buildOf(dst) != buildOf(src) {
		if err := replaceDir(src, dst); err != nil {
			return Folder{}, fmt.Errorf("copy the browser extension to %s: %w", dst, err)
		}
	}
	b, _ := json.MarshalIndent(folderConfig{Server: strings.TrimSuffix(server, "/"), Key: key}, "", "  ")
	if err := writeFileAtomic(filepath.Join(dst, ConfigFile), append(b, '\n')); err != nil {
		return Folder{}, err
	}
	return Folder{Path: dst, Key: key, Version: version}, nil
}

// replaceDir puts a copy of src at dst: copied next to it first, then swapped in, so a failed copy leaves dst as it
// was.
func replaceDir(src, dst string) error {
	if err := os.MkdirAll(filepath.Dir(dst), 0o700); err != nil {
		return err
	}
	tmp := dst + ".new"
	_ = os.RemoveAll(tmp)
	if err := copyTree(src, tmp); err != nil {
		_ = os.RemoveAll(tmp)
		return err
	}
	old := dst + ".old"
	_ = os.RemoveAll(old)
	if _, err := os.Stat(dst); err == nil {
		if err := os.Rename(dst, old); err != nil {
			_ = os.RemoveAll(tmp)
			return err
		}
	}
	if err := os.Rename(tmp, dst); err != nil {
		_ = os.Rename(old, dst)
		return err
	}
	_ = os.RemoveAll(old)
	return nil
}

func copyTree(src, dst string) error {
	return filepath.WalkDir(src, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(src, p)
		if err != nil {
			return err
		}
		target := filepath.Join(dst, rel)
		switch {
		case d.IsDir():
			return os.MkdirAll(target, 0o700)
		case d.Type().IsRegular():
			if rel == ConfigFile {
				return nil // never ship a config from the bundle
			}
			b, err := os.ReadFile(p)
			if err != nil {
				return err
			}
			return os.WriteFile(target, b, 0o600)
		}
		return nil // links and other files are not part of an extension
	})
}

func writeFileAtomic(path string, b []byte) error {
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}
