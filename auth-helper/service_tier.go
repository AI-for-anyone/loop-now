package authhelper

import (
	"bytes"
	"os"
	"path/filepath"
)

// ValidateServiceTierEntry admits only the binary's own fixed adapter, never
// a project-supplied extension. Install materializes it with the other assets.
func ValidateServiceTierEntry(path string) bool { return validEntry(path, "codex-service-tier.mjs") }

// ValidatePermissionGateEntry admits only the binary's own Pi permission gate
// (pi-permission-gate.mjs), installed by Install with the other assets.
func ValidatePermissionGateEntry(path string) bool { return validEntry(path, "pi-permission-gate.mjs") }

// ValidatePiBrowserEntry admits only the binary's own Pi extension of Loop Now's
// browser tools (pi-browser-tools.mjs), installed with the other assets.
func ValidatePiBrowserEntry(path string) bool { return validEntry(path, "pi-browser-tools.mjs") }

// validEntry reports whether path is a regular file whose content is the
// embedded asset name.
func validEntry(path, name string) bool {
	if !filepath.IsAbs(path) {
		return false
	}
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() {
		return false
	}
	expected, err := assets.ReadFile(name)
	if err != nil || info.Size() != int64(len(expected)) {
		return false
	}
	actual, err := os.ReadFile(path)
	return err == nil && bytes.Equal(actual, expected)
}
