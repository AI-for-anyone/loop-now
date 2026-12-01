package runtimes

import (
	"context"
	"time"

	"loop-now/internal/server/acpcli"
	"loop-now/internal/server/agentruntime"
	"loop-now/internal/server/picli"
)

// pi checks the Pi on this computer: pi on the login shell's PATH, its version (older than the runtime's minimum is
// unsupported), and the login as the last read of its model list found it (PiLogin): Pi has a login per model provider,
// and counts as logged in when it lists a model it can run. Before that read there is no conclusion (unknown).
func (c *Checker) pi(ctx context.Context, at time.Time) Status {
	s := Status{ID: agentruntime.Pi, CheckedAt: at}
	reason := func(r string) Status {
		s.UnavailableReason = &r
		return s
	}
	found := picli.Found{Path: c.PiBin}
	if c.PiBin == "" {
		var dirs []string
		if c.UserPath != nil {
			dirs = c.UserPath(ctx)
		}
		var err error
		if found, err = picli.Find(dirs); err != nil {
			return reason(ReasonNotFound)
		}
	}
	var env []string
	if c.PiEnv != nil {
		env = c.PiEnv(ctx, found.Dir)
	}
	if env == nil {
		return reason(ReasonNotFound)
	}
	s.BinaryPath = &found.Path
	version, err := picli.Version(ctx, found.Path, env)
	if err != nil {
		return reason(ReasonVersionFailed)
	}
	s.Version = &version
	if rt, _ := agentruntime.ByID(agentruntime.Pi); !picli.AtLeast(version, rt.MinVersion) {
		return reason(ReasonVersionUnsupported)
	}
	s.Available = true
	login := &Login{State: LoginUnknown}
	if c.PiLogin != nil {
		switch c.PiLogin() {
		case acpcli.LoggedIn:
			login.State = LoginLoggedIn
		case acpcli.LoggedOut:
			login.State = LoginLoggedOut
		}
	}
	s.Login = login
	return s
}
