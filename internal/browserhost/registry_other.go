//go:build !windows

package browserhost

import "errors"

// systemRegistry: only Windows has a registry.
type systemRegistry struct{}

var errNoRegistry = errors.New("this system has no registry")

func (systemRegistry) set(string, string) error   { return errNoRegistry }
func (systemRegistry) get(string) (string, error) { return "", errNoRegistry }
func (systemRegistry) remove(string) error        { return errNoRegistry }
