package browserhost

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
)

// Folder is the folder in the server's data folder that holds the helper, ConnectionFile and InstallFile.
const Folder = "browser-host"

// InstallFile records where the helper was registered, so the server registers it again on every start (with its
// address of the day) and Uninstall knows what to remove.
const InstallFile = "install.json"

// manifestFile is the name of the native messaging host manifest in a browser's NativeMessagingHosts folder.
const manifestFile = HostName + ".json"

// Binary is the helper's file name on goos.
func Binary(goos string) string {
	if goos == "windows" {
		return "loop-now-browser-host.exe"
	}
	return "loop-now-browser-host"
}

// Options say what to install where.
type Options struct {
	// DataDir is the server's data folder; the helper goes to DataDir/Folder.
	DataDir string
	// Helper is the helper program to copy there (the one next to loop-server in a release).
	Helper string
	// Connection is what the helper answers.
	Connection Connection
	// Home is the current user's home folder, where the browsers keep their settings.
	Home string
	// Dirs, when set, are the only NativeMessagingHosts folders to register in (a test browser profile's
	// <user-data-dir>/NativeMessagingHosts); otherwise the browsers of the current user (Locations).
	Dirs []string
	// GOOS is the system (runtime.GOOS when empty).
	GOOS string
	// registry stands in for the Windows registry in tests; nil is the real one.
	registry registry
}

func (o Options) goos() string {
	if o.GOOS != "" {
		return o.GOOS
	}
	return runtime.GOOS
}

func (o Options) folder() string { return filepath.Join(o.DataDir, Folder) }

func (o Options) reg() registry {
	if o.registry != nil {
		return o.registry
	}
	return systemRegistry{}
}

// Browser is one browser the helper can be registered with.
type Browser struct {
	Name string
	// Dir is its NativeMessagingHosts folder (macOS, Linux); Key its registry key under HKEY_CURRENT_USER (Windows).
	Dir, Key string
	// always: register even when the browser keeps no settings here yet (Google Chrome, which the extension is for);
	// the others only when installed.
	always bool
}

// Locations are the browsers of the current user the helper is registered with on goos.
func Locations(goos, home string) []Browser {
	switch goos {
	case "darwin":
		as := filepath.Join(home, "Library", "Application Support")
		return []Browser{
			{Name: "Google Chrome", Dir: filepath.Join(as, "Google", "Chrome", "NativeMessagingHosts"), always: true},
			{Name: "Google Chrome Beta", Dir: filepath.Join(as, "Google", "Chrome Beta", "NativeMessagingHosts")},
			{Name: "Google Chrome Dev", Dir: filepath.Join(as, "Google", "Chrome Dev", "NativeMessagingHosts")},
			{Name: "Google Chrome Canary", Dir: filepath.Join(as, "Google", "Chrome Canary", "NativeMessagingHosts")},
			{Name: "Chromium", Dir: filepath.Join(as, "Chromium", "NativeMessagingHosts")},
			{Name: "Microsoft Edge", Dir: filepath.Join(as, "Microsoft Edge", "NativeMessagingHosts")},
			{Name: "Brave", Dir: filepath.Join(as, "BraveSoftware", "Brave-Browser", "NativeMessagingHosts")},
		}
	case "windows":
		return []Browser{
			{Name: "Google Chrome", Key: `Software\Google\Chrome\NativeMessagingHosts\` + HostName, always: true},
			{Name: "Chromium", Key: `Software\Chromium\NativeMessagingHosts\` + HostName},
			{Name: "Microsoft Edge", Key: `Software\Microsoft\Edge\NativeMessagingHosts\` + HostName},
		}
	default:
		cfg := filepath.Join(home, ".config")
		return []Browser{
			{Name: "Google Chrome", Dir: filepath.Join(cfg, "google-chrome", "NativeMessagingHosts"), always: true},
			{Name: "Google Chrome Beta", Dir: filepath.Join(cfg, "google-chrome-beta", "NativeMessagingHosts")},
			{Name: "Google Chrome Dev", Dir: filepath.Join(cfg, "google-chrome-unstable", "NativeMessagingHosts")},
			{Name: "Chromium", Dir: filepath.Join(cfg, "chromium", "NativeMessagingHosts")},
			{Name: "Microsoft Edge", Dir: filepath.Join(cfg, "microsoft-edge", "NativeMessagingHosts")},
			{Name: "Brave", Dir: filepath.Join(cfg, "BraveSoftware", "Brave-Browser", "NativeMessagingHosts")},
		}
	}
}

// installed is InstallFile.
type installed struct {
	// Dirs: registered only in these folders; empty: with the browsers of the current user.
	Dirs []string `json:"dirs,omitempty"`
	// Browsers are the names it is registered with (none for Dirs), Places the folders or registry keys.
	Browsers []string `json:"browsers"`
	Places   []string `json:"places"`
}

// hostManifest is Chrome's native messaging host manifest.
type hostManifest struct {
	Name           string   `json:"name"`
	Description    string   `json:"description"`
	Path           string   `json:"path"`
	Type           string   `json:"type"`
	AllowedOrigins []string `json:"allowed_origins"`
}

// Status says whether the helper is registered and answers with this server.
type Status struct {
	Installed bool
	Browsers  []string
}

// Installed reports whether DataDir has an earlier installation, and its Dirs (nil for the current user's browsers).
func Installed(dataDir string) (bool, []string) {
	in, err := readInstalled(filepath.Join(dataDir, Folder))
	if err != nil {
		return false, nil
	}
	return true, in.Dirs
}

func readInstalled(folder string) (installed, error) {
	b, err := os.ReadFile(filepath.Join(folder, InstallFile))
	if err != nil {
		return installed{}, err
	}
	var in installed
	if err := json.Unmarshal(b, &in); err != nil {
		return installed{}, err
	}
	return in, nil
}

// Install copies the helper into DataDir/Folder (when it changed), writes ConnectionFile, and registers the helper with
// the browsers (or in Dirs), replacing an earlier registration of this host. It reports the browsers registered with.
func Install(o Options) (Status, error) {
	if o.DataDir == "" {
		return Status{}, errors.New("no data folder")
	}
	if o.Helper == "" {
		return Status{}, errors.New("this build has no browser helper (" + Binary(o.goos()) + ")")
	}
	src, err := os.ReadFile(o.Helper)
	if err != nil {
		return Status{}, fmt.Errorf("read the browser helper: %w", err)
	}
	folder := o.folder()
	if err := os.MkdirAll(folder, 0o700); err != nil {
		return Status{}, err
	}
	helper := filepath.Join(folder, Binary(o.goos()))
	if have, err := os.ReadFile(helper); err != nil || !bytes.Equal(have, src) {
		// A new file swapped in: macOS keeps a signature check per file, which a binary rewritten in place would fail.
		if err := writeFileAtomic(helper, src, 0o700); err != nil {
			return Status{}, fmt.Errorf("copy the browser helper: %w", err)
		}
	}
	if err := writeConnection(folder, o.Connection); err != nil {
		return Status{}, err
	}
	m, _ := json.MarshalIndent(hostManifest{
		Name:           HostName,
		Description:    "Loop Now: tells Loop Now's Chrome extension where Loop Now runs on this computer",
		Path:           helper,
		Type:           "stdio",
		AllowedOrigins: AllowedOrigins(),
	}, "", "  ")
	m = append(m, '\n')
	// A registration in places this installation no longer uses (another set of Dirs) is removed.
	old, _ := readInstalled(folder)
	in := installed{Dirs: o.Dirs, Browsers: []string{}, Places: []string{}}
	if len(o.Dirs) > 0 {
		for _, d := range o.Dirs {
			if err := writeManifest(d, m); err != nil {
				return Status{}, err
			}
			in.Places = append(in.Places, d)
		}
	} else {
		var errs []error
		for _, b := range Locations(o.goos(), o.Home) {
			if !b.always && !browserPresent(b) {
				continue
			}
			var err error
			if b.Key != "" {
				err = registerKey(o, b.Key, m)
				in.Places = append(in.Places, b.Key)
			} else {
				err = writeManifest(b.Dir, m)
				in.Places = append(in.Places, b.Dir)
			}
			if err != nil {
				errs = append(errs, fmt.Errorf("%s: %w", b.Name, err))
				in.Places = in.Places[:len(in.Places)-1]
				continue
			}
			in.Browsers = append(in.Browsers, b.Name)
		}
		if len(in.Browsers) == 0 {
			return Status{}, errors.Join(errs...)
		}
	}
	for _, p := range old.Places {
		if !slices.Contains(in.Places, p) && owns(o, p) {
			removePlace(o, p)
		}
	}
	b, _ := json.MarshalIndent(in, "", "  ")
	if err := writeFileAtomic(filepath.Join(folder, InstallFile), append(b, '\n'), 0o600); err != nil {
		return Status{}, err
	}
	return Status{Installed: true, Browsers: in.Browsers}, nil
}

// browserPresent: the browser keeps its settings for this user here (it is installed and was started once).
func browserPresent(b Browser) bool {
	if b.Key != "" {
		return true // registry keys cost nothing; Chromium and Edge read their own
	}
	_, err := os.Stat(filepath.Dir(b.Dir))
	return err == nil
}

// registerKey writes the manifest next to the helper and points the browser's registry key at it.
func registerKey(o Options, key string, manifest []byte) error {
	path := filepath.Join(o.folder(), manifestFile)
	if err := writeFileAtomic(path, manifest, 0o600); err != nil {
		return err
	}
	return o.reg().set(key, path)
}

func writeManifest(dir string, manifest []byte) error {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	return writeFileAtomic(filepath.Join(dir, manifestFile), manifest, 0o644)
}

// owns reports whether the registration at place is this installation's: the manifest there names this data folder's
// helper, or the registry key points at this data folder's manifest. Another Loop Now on this computer (another desktop
// profile, a server of its own) that registered later owns it instead, and it is left alone.
func owns(o Options, place string) bool {
	folder := o.folder()
	if isKey(place) {
		v, err := o.reg().get(place)
		return err == nil && filepath.Clean(v) == filepath.Join(folder, manifestFile)
	}
	b, err := os.ReadFile(filepath.Join(place, manifestFile))
	if err != nil {
		return false
	}
	var m hostManifest
	return json.Unmarshal(b, &m) == nil && filepath.Clean(m.Path) == filepath.Join(folder, Binary(o.goos()))
}

func isKey(place string) bool { return strings.HasPrefix(place, `Software\`) }

func removePlace(o Options, place string) {
	if isKey(place) {
		_ = o.reg().remove(place)
		return
	}
	_ = os.Remove(filepath.Join(place, manifestFile))
}

// Uninstall removes the registration Install made, where it is still this installation's (owns), and the helper's
// folder. Nothing installed is not an error.
func Uninstall(o Options) error {
	folder := o.folder()
	in, err := readInstalled(folder)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	for _, p := range in.Places {
		if owns(o, p) {
			removePlace(o, p)
		}
	}
	return os.RemoveAll(folder)
}

// Check reports whether the helper is registered and answers with server: InstallFile is there, the helper is there,
// every registration is in place and still this installation's (owns), and ConnectionFile names server.
func Check(o Options, server string) Status {
	folder := o.folder()
	in, err := readInstalled(folder)
	if err != nil || len(in.Places) == 0 {
		return Status{}
	}
	if _, err := os.Stat(filepath.Join(folder, Binary(o.goos()))); err != nil {
		return Status{}
	}
	c, err := readConnection(folder)
	if err != nil || c.Server != server {
		return Status{}
	}
	for _, p := range in.Places {
		if !owns(o, p) {
			return Status{}
		}
	}
	return Status{Installed: true, Browsers: in.Browsers}
}

// registry is the part of the Windows registry Install uses: the default value of a key under HKEY_CURRENT_USER.
type registry interface {
	set(key, value string) error
	get(key string) (string, error)
	remove(key string) error
}
