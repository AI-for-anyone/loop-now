package authhelper

import (
	"os"
	"path/filepath"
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
