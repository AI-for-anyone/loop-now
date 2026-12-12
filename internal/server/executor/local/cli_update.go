package local

import (
	"context"
	"os"
	"path/filepath"

	"loop-now/internal/server/agentconfig"
	"loop-now/internal/server/executor"
)

// cliFile is the file a runtime's process was started from: the executable after symlinks, that file as it was, and
// the version read at the start. A CLI that updates itself moves a link to a new release (Codex's standalone install,
// Claude Code's native one) or writes a new file over the old one (a package manager); a process started before goes
// on running the old file, and a model the update brought may not work in it, although the shared model list offers it.
type cliFile struct {
	path    string
	info    os.FileInfo // nil when the file could not be read: nothing is known
	version string      // empty when the runtime's version is not read (a local command)
}

// readCLIFile reads what the executable bin is now, with the version read from it; nothing is known when it cannot be
// read.
func readCLIFile(bin, version string) cliFile {
	if bin == "" {
		return cliFile{}
	}
	real, err := filepath.EvalSymlinks(bin)
	if err != nil {
		return cliFile{}
	}
	info, err := os.Stat(real)
	if err != nil || !info.Mode().IsRegular() {
		return cliFile{}
	}
	return cliFile{path: real, info: info, version: version}
}

// replacedBy reports whether now is another file than f: another file after symlinks, or the same name holding a new
// file or new content. When either is unknown it reports false: an executable that cannot be read now (removed
// halfway through an update) is no reason to stop a process that still runs.
func (f cliFile) replacedBy(now cliFile) bool {
	if f.info == nil || now.info == nil {
		return false
	}
	return f.path != now.path || !os.SameFile(f.info, now.info) || f.info.Size() != now.info.Size() || !f.info.ModTime().Equal(now.info.ModTime())
}

// cliNow is the executable the runtime that runs snap would start now (see driver.locate); nothing is known when it is
// not found.
func (e *Executor) cliNow(ctx context.Context, snap agentconfig.Snapshot) cliFile {
	bin, err := e.driverFor(snap).locate(ctx)
	if err != nil {
		return cliFile{}
	}
	return readCLIFile(bin, "")
}

// listedModels are the models the catalog lists for provider when a process of it starts, with the model it starts
// on; nil when the catalog has no list for it (nothing is known).
func (e *Executor) listedModels(snap agentconfig.Snapshot) map[string]bool {
	if e.o.Models == nil {
		return nil
	}
	p, ok := e.o.Models.Provider(snap.Provider)
	if !ok || p == nil || len(p.Models) == 0 {
		return nil
	}
	out := map[string]bool{snap.ModelID: true}
	for _, m := range p.Models {
		out[m.ID] = true
	}
	return out
}

// renewal is why the live process p, which could take a message with snap (how), is replaced by a new one before the
// turn all the same; "" keeps it. Executor.mu is held, and p has no background work (a restart would stop it, so the
// process stays until the work has ended).
//   - Its CLI changed on this computer since it started (cliNow is what would start now): the new process runs the
//     CLI found now (stopCLIUpdated).
//   - The model to switch to was not in the list when it started (the list changed since, as when its CLI's update
//     brought a model): the process may not know it, so a new one starts with it (stopConfigChanged), as every change
//     of model did before processes switched in place.
func (e *Executor) renewal(p *proc, snap agentconfig.Snapshot, how reuse, cliNow cliFile) string {
	if p.cli.replacedBy(cliNow) {
		return stopCLIUpdated
	}
	if how == reuseSwitch && p.startModels != nil && !p.startModels[snap.ModelID] {
		return stopConfigChanged
	}
	return ""
}

// cliUpdateOf is what a turn reports when its new process p replaced one started from the file from: the update, when
// p runs another file, whatever stopped the old process (an update found before the turn, or a change of settings that
// restarts it anyway); nil when it runs the same file, or a new file of the same version (a reinstall: the restart is
// in the process records only).
func cliUpdateOf(from cliFile, p *proc) *executor.CLIUpdate {
	if !from.replacedBy(p.cli) || from.version != "" && from.version == p.cli.version {
		return nil
	}
	return &executor.CLIUpdate{FromVersion: from.version, ToVersion: p.cli.version}
}
