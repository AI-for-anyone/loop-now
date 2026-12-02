package authhelper

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
)

func TestPermissionGateEntryMustMatchEmbeddedGate(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	parent := filepath.Join(root, "private")
	if err = os.Mkdir(parent, 0700); err != nil {
		t.Fatal(err)
	}
	dir, err := Install(filepath.Join(parent, "helpers"))
	if err != nil {
		t.Fatal(err)
	}
	entry := filepath.Join(dir, "pi-permission-gate.mjs")
	if !ValidatePermissionGateEntry(entry) {
		t.Fatal("installed gate rejected")
	}
	if ValidatePermissionGateEntry(filepath.Join(dir, "codex-service-tier.mjs")) || ValidateServiceTierEntry(entry) {
		t.Fatal("one asset admitted as the other")
	}
	if err = os.WriteFile(entry, []byte("export default ()=>{}"), 0600); err != nil {
		t.Fatal(err)
	}
	if ValidatePermissionGateEntry(entry) {
		t.Fatal("modified gate admitted")
	}
}

// The gate's rules (paths, the read-only command list, the danger list, the model review and the dialog with Loop
// Now) are tested in JavaScript with Node's test runner against the embedded file itself; CI's server job has Node.
func TestPermissionGateRules(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the rule tests use Unix paths")
	}
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node is not on PATH")
	}
	cmd := exec.Command(node, "--test", "--test-reporter=spec", filepath.Join("testdata", "pi-permission-gate.test.mjs"))
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("node --test failed: %v\n%s", err, out)
	}
	t.Logf("%s", out)
}
