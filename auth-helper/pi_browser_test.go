package authhelper

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
)

func TestPiBrowserEntryMustMatchEmbeddedExtension(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	parent := filepath.Join(root, "private")
	if err = os.Mkdir(parent, 0o700); err != nil {
		t.Fatal(err)
	}
	dir, err := Install(filepath.Join(parent, "helpers"))
	if err != nil {
		t.Fatal(err)
	}
	entry := filepath.Join(dir, "pi-browser-tools.mjs")
	if !ValidatePiBrowserEntry(entry) {
		t.Fatal("installed extension rejected")
	}
	if ValidatePiBrowserEntry(filepath.Join(dir, "codex-service-tier.mjs")) || ValidateServiceTierEntry(entry) {
		t.Fatal("one asset admitted as the other")
	}
	if err = os.WriteFile(entry, []byte("export default ()=>{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	if ValidatePiBrowserEntry(entry) {
		t.Fatal("modified extension admitted")
	}
}

// The extension itself (its tools, starting loopctl's server on the first call, tool call ids, images, errors and
// cancelling) is tested in JavaScript with Node's test runner (testdata/pi-browser-tools.test.mjs); CI's server job
// has Node.
func TestPiBrowserToolsExtension(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the test's loopctl is a shell script")
	}
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node is not on PATH")
	}
	cmd := exec.Command(node, "--test", "--test-reporter=spec", filepath.Join("testdata", "pi-browser-tools.test.mjs"))
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("node --test failed: %v\n%s", err, out)
	}
}
