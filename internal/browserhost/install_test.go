package browserhost

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

type fakeRegistry map[string]string

func (r fakeRegistry) set(k, v string) error { r[k] = v; return nil }
func (r fakeRegistry) get(k string) (string, error) {
	v, ok := r[k]
	if !ok {
		return "", os.ErrNotExist
	}
	return v, nil
}
func (r fakeRegistry) remove(k string) error { delete(r, k); return nil }

func helperFile(t *testing.T, content string) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "helper")
	if err := os.WriteFile(p, []byte(content), 0o755); err != nil {
		t.Fatal(err)
	}
	return p
}

func readManifest(t *testing.T, path string) hostManifest {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("manifest: %v", err)
	}
	var m hostManifest
	if err := json.Unmarshal(b, &m); err != nil {
		t.Fatal(err)
	}
	return m
}

func TestInstallInGivenFolders(t *testing.T) {
	data := t.TempDir()
	d1, d2 := filepath.Join(t.TempDir(), "p1", "NativeMessagingHosts"), filepath.Join(t.TempDir(), "p2", "NativeMessagingHosts")
	o := Options{DataDir: data, Helper: helperFile(t, "v1"), Connection: Connection{Server: "http://127.0.0.1:1234", Key: "key-1"}, Dirs: []string{d1, d2}, GOOS: "darwin"}
	st, err := Install(o)
	if err != nil {
		t.Fatalf("Install: %v", err)
	}
	if !st.Installed || len(st.Browsers) != 0 {
		t.Fatalf("status: %+v", st)
	}
	helper := filepath.Join(data, Folder, Binary("darwin"))
	if b, err := os.ReadFile(helper); err != nil || string(b) != "v1" {
		t.Fatalf("helper copy: %q %v", b, err)
	}
	if fi, _ := os.Stat(helper); fi.Mode().Perm()&0o100 == 0 {
		t.Fatalf("the helper copy should be executable: %v", fi.Mode())
	}
	for _, d := range []string{d1, d2} {
		m := readManifest(t, filepath.Join(d, HostName+".json"))
		if m.Name != HostName || m.Type != "stdio" || m.Path != helper || !slices.Equal(m.AllowedOrigins, AllowedOrigins()) {
			t.Fatalf("manifest in %s: %+v", d, m)
		}
	}
	c, err := readConnection(filepath.Join(data, Folder))
	if err != nil || c.Server != "http://127.0.0.1:1234" || c.Key != "key-1" {
		t.Fatalf("connection: %+v %v", c, err)
	}
	if fi, _ := os.Stat(filepath.Join(data, Folder, ConnectionFile)); fi.Mode().Perm() != 0o600 {
		t.Fatalf("the connection file holds the key and must be private: %v", fi.Mode())
	}
	if got := Check(o, "http://127.0.0.1:1234"); !got.Installed {
		t.Fatal("Check should see the installation")
	}
	if got := Check(o, "http://127.0.0.1:9999"); got.Installed {
		t.Fatal("Check should not count an installation that answers with another server")
	}
	if ok, dirs := Installed(data); !ok || !slices.Equal(dirs, []string{d1, d2}) {
		t.Fatalf("Installed: %v %v", ok, dirs)
	}

	// Installing again with a new helper and only one folder replaces the helper and drops the other folder.
	o.Helper, o.Dirs, o.Connection.Server = helperFile(t, "v2"), []string{d1}, "http://127.0.0.1:5678"
	if _, err := Install(o); err != nil {
		t.Fatalf("Install again: %v", err)
	}
	if b, _ := os.ReadFile(helper); string(b) != "v2" {
		t.Fatalf("the helper should be replaced: %q", b)
	}
	if _, err := os.Stat(filepath.Join(d2, HostName+".json")); !os.IsNotExist(err) {
		t.Fatalf("the manifest in the folder no longer used should be removed: %v", err)
	}
	if !Check(o, "http://127.0.0.1:5678").Installed {
		t.Fatal("Check after the second install")
	}

	// A removed manifest makes it not installed; Uninstall removes everything.
	if err := os.Remove(filepath.Join(d1, HostName+".json")); err != nil {
		t.Fatal(err)
	}
	if Check(o, "http://127.0.0.1:5678").Installed {
		t.Fatal("Check should notice a missing manifest")
	}
	if _, err := Install(o); err != nil {
		t.Fatal(err)
	}
	if err := Uninstall(o); err != nil {
		t.Fatalf("Uninstall: %v", err)
	}
	if _, err := os.Stat(filepath.Join(d1, HostName+".json")); !os.IsNotExist(err) {
		t.Fatalf("Uninstall should remove the manifest: %v", err)
	}
	if _, err := os.Stat(filepath.Join(data, Folder)); !os.IsNotExist(err) {
		t.Fatalf("Uninstall should remove the helper folder: %v", err)
	}
	if ok, _ := Installed(data); ok {
		t.Fatal("nothing should be installed after Uninstall")
	}
	if err := Uninstall(o); err != nil {
		t.Fatalf("Uninstall with nothing installed: %v", err)
	}
}

func TestInstallForTheUsersBrowsersOnMac(t *testing.T) {
	home := t.TempDir()
	as := filepath.Join(home, "Library", "Application Support")
	// Edge keeps settings here (installed); Brave and Chromium do not; Chrome is registered either way.
	if err := os.MkdirAll(filepath.Join(as, "Microsoft Edge"), 0o700); err != nil {
		t.Fatal(err)
	}
	o := Options{DataDir: t.TempDir(), Helper: helperFile(t, "x"), Connection: Connection{Server: "http://127.0.0.1:1", Key: "k"}, Home: home, GOOS: "darwin"}
	st, err := Install(o)
	if err != nil {
		t.Fatalf("Install: %v", err)
	}
	if !slices.Equal(st.Browsers, []string{"Google Chrome", "Microsoft Edge"}) {
		t.Fatalf("browsers: %v", st.Browsers)
	}
	for _, p := range []string{filepath.Join(as, "Google", "Chrome", "NativeMessagingHosts", HostName+".json"), filepath.Join(as, "Microsoft Edge", "NativeMessagingHosts", HostName+".json")} {
		if _, err := os.Stat(p); err != nil {
			t.Fatalf("manifest %s: %v", p, err)
		}
	}
	if _, err := os.Stat(filepath.Join(as, "BraveSoftware")); !os.IsNotExist(err) {
		t.Fatal("a browser that is not installed should get no folder")
	}
	if got := Check(o, "http://127.0.0.1:1"); !got.Installed || !slices.Equal(got.Browsers, st.Browsers) {
		t.Fatalf("Check: %+v", got)
	}
	if err := Uninstall(o); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(as, "Google", "Chrome", "NativeMessagingHosts", HostName+".json")); !os.IsNotExist(err) {
		t.Fatal("Uninstall should remove Chrome's manifest")
	}
}

func TestInstallOnWindowsUsesTheRegistry(t *testing.T) {
	reg := fakeRegistry{}
	data := t.TempDir()
	o := Options{DataDir: data, Helper: helperFile(t, "exe"), Connection: Connection{Server: "http://127.0.0.1:2", Key: "k"}, Home: t.TempDir(), GOOS: "windows", registry: reg}
	st, err := Install(o)
	if err != nil {
		t.Fatalf("Install: %v", err)
	}
	if !slices.Equal(st.Browsers, []string{"Google Chrome", "Chromium", "Microsoft Edge"}) {
		t.Fatalf("browsers: %v", st.Browsers)
	}
	manifest := filepath.Join(data, Folder, HostName+".json")
	if reg[`Software\Google\Chrome\NativeMessagingHosts\`+HostName] != manifest {
		t.Fatalf("registry: %v", reg)
	}
	if m := readManifest(t, manifest); m.Path != filepath.Join(data, Folder, "loop-now-browser-host.exe") {
		t.Fatalf("manifest path: %s", m.Path)
	}
	if !Check(o, "http://127.0.0.1:2").Installed {
		t.Fatal("Check")
	}
	delete(reg, `Software\Microsoft\Edge\NativeMessagingHosts\`+HostName)
	if Check(o, "http://127.0.0.1:2").Installed {
		t.Fatal("Check should notice a missing registry key")
	}
	if err := Uninstall(o); err != nil {
		t.Fatal(err)
	}
	if len(reg) != 0 {
		t.Fatalf("Uninstall should remove the registry keys: %v", reg)
	}
}

func TestInstallWithoutHelper(t *testing.T) {
	if _, err := Install(Options{DataDir: t.TempDir(), Dirs: []string{t.TempDir()}}); err == nil {
		t.Fatal("Install without a helper should fail")
	}
}

// Two Loop Now on one computer register in the same place: the last one owns the registration. The other is not
// installed any more, and removing it, or registering it elsewhere, leaves the owner's registration alone.
func TestARegistrationTakenOverByAnotherLoopNow(t *testing.T) {
	hosts := filepath.Join(t.TempDir(), "NativeMessagingHosts")
	a := Options{DataDir: t.TempDir(), Helper: helperFile(t, "a"), Connection: Connection{Server: "http://127.0.0.1:1", Key: "ka"}, Dirs: []string{hosts}, GOOS: "darwin"}
	b := Options{DataDir: t.TempDir(), Helper: helperFile(t, "b"), Connection: Connection{Server: "http://127.0.0.1:2", Key: "kb"}, Dirs: []string{hosts}, GOOS: "darwin"}
	if _, err := Install(a); err != nil {
		t.Fatal(err)
	}
	if _, err := Install(b); err != nil {
		t.Fatal(err)
	}
	if Check(a, "http://127.0.0.1:1").Installed {
		t.Fatal("A's registration was taken over by B; A should not count as installed")
	}
	if !Check(b, "http://127.0.0.1:2").Installed {
		t.Fatal("B owns the registration")
	}
	// A registers somewhere else: it does not remove B's manifest from the place it used before.
	a.Dirs = []string{filepath.Join(t.TempDir(), "elsewhere")}
	if _, err := Install(a); err != nil {
		t.Fatal(err)
	}
	if !Check(b, "http://127.0.0.1:2").Installed {
		t.Fatal("A moving away removed B's registration")
	}
	a.Dirs = []string{hosts}
	if _, err := Install(a); err != nil {
		t.Fatal(err)
	}
	if _, err := Install(b); err != nil {
		t.Fatal(err)
	}
	if err := Uninstall(a); err != nil {
		t.Fatal(err)
	}
	if !Check(b, "http://127.0.0.1:2").Installed {
		t.Fatal("uninstalling A removed B's registration")
	}
	if m := readManifest(t, filepath.Join(hosts, HostName+".json")); m.Path != filepath.Join(b.DataDir, Folder, Binary("darwin")) {
		t.Fatalf("manifest points at %s", m.Path)
	}
}

func TestARegistryKeyTakenOverByAnotherLoopNow(t *testing.T) {
	reg := fakeRegistry{}
	a := Options{DataDir: t.TempDir(), Helper: helperFile(t, "a"), Connection: Connection{Server: "http://127.0.0.1:1", Key: "ka"}, Home: t.TempDir(), GOOS: "windows", registry: reg}
	b := Options{DataDir: t.TempDir(), Helper: helperFile(t, "b"), Connection: Connection{Server: "http://127.0.0.1:2", Key: "kb"}, Home: t.TempDir(), GOOS: "windows", registry: reg}
	if _, err := Install(a); err != nil {
		t.Fatal(err)
	}
	if _, err := Install(b); err != nil {
		t.Fatal(err)
	}
	if Check(a, "http://127.0.0.1:1").Installed || !Check(b, "http://127.0.0.1:2").Installed {
		t.Fatal("the registry keys point at B's manifest now")
	}
	if err := Uninstall(a); err != nil {
		t.Fatal(err)
	}
	if !Check(b, "http://127.0.0.1:2").Installed || len(reg) != 3 {
		t.Fatalf("uninstalling A removed B's keys: %v", reg)
	}
}
