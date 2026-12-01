package local

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"time"

	"loop-now/internal/procgroup"
	"loop-now/internal/server/acpcli"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/executor/local/pirpc"
	"loop-now/internal/server/picli"
)

// piBinary finds pi: tests and explicit configuration use Options.PiBin; otherwise it is looked up on the PATH of the
// person's login shell.
func (e *Executor) piBinary(ctx context.Context) (picli.Found, error) {
	if e.o.PiBin != "" {
		if info, err := os.Stat(e.o.PiBin); err != nil || info.IsDir() {
			return picli.Found{}, picli.ErrNotFound
		}
		return picli.Found{Path: e.o.PiBin, Dir: filepath.Dir(e.o.PiBin)}, nil
	}
	var dirs []string
	if e.o.UserPath != nil {
		dirs = e.o.UserPath(ctx)
	}
	return picli.Find(dirs)
}

// piAgentDir is Pi's own agent directory (PI_CODING_AGENT_DIR, else ~/.pi/agent in the real home), where its login,
// models and settings are; empty when the home cannot be read.
func (e *Executor) piAgentDir() string {
	home, err := e.o.RealHome()
	if err != nil || !filepath.IsAbs(home) {
		return ""
	}
	return picli.AgentDir(e.o.Getenv, home)
}

// PiHelperEnv is the environment for running pi outside an Agent (--version, the model list): the real HOME, USER, the
// base part of the run PATH plus the PATH of the person's login shell and the directory pi was found in, the
// passed-through variables, and Pi's own agent directory. GET /runtimes uses it too; nil when the home cannot be read.
func (e *Executor) PiHelperEnv(ctx context.Context, foundIn string) []string {
	home, err := e.o.RealHome()
	if err != nil || !filepath.IsAbs(home) {
		return nil
	}
	var dirs []string
	if e.o.UserPath != nil {
		dirs = e.o.UserPath(ctx)
	}
	var extra []string
	for _, name := range e.o.Passthrough {
		if v := e.o.Getenv(name); v != "" && !executor.IsReservedEnv(name) && !e.modelSecretEnv(name) {
			extra = append(extra, name+"="+v)
		}
	}
	path := picli.PathWith(append(filepath.SplitList(e.o.ExecBasePath), dirs...), foundIn)
	return picli.Env(picli.EnvOptions{Home: home, AgentDir: picli.AgentDir(e.o.Getenv, home), User: e.o.Username, Path: path, Extra: extra})
}

// piVersion reads the version of the pi found and checks it is supported.
func (e *Executor) piVersion(ctx context.Context, found picli.Found) (string, error) {
	version, err := picli.Version(ctx, found.Path, e.PiHelperEnv(ctx, found.Dir))
	if err != nil {
		return "", fail(executor.ErrRuntimeUnavailable, "Could not read the version of Pi on this computer (%s): %v", found.Path, err)
	}
	if min := piMinVersion(); !picli.AtLeast(version, min) {
		return version, fail(executor.ErrRuntimeUnavailable, "Pi %s on this computer is older than %s, the oldest version Loop Now supports. Update Pi (pi update) and try again.", version, min)
	}
	return version, nil
}

// piListArgs start a pi that only answers questions: no session, and none of the person's extensions, Skills, prompt
// templates, themes, MCP servers or project files (its login, models and settings are still its own).
var piListArgs = []string{"--mode", "rpc", "--no-session", "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-themes",
	"--no-mcp", "--no-approve", "--no-context-files"}

// PiModels returns the models the pi on this computer lists for its own login (RPC get_available_models), for the
// model catalog. It also keeps Pi's login conclusion (PiLoginState): a list with models means logged in, an empty one
// logged out.
func (e *Executor) PiModels(ctx context.Context) ([]picli.Model, error) {
	found, err := e.piBinary(ctx)
	if err != nil {
		return nil, err
	}
	env := e.PiHelperEnv(ctx, found.Dir)
	if env == nil {
		return nil, errors.New("the real home directory cannot be read")
	}
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	cmd := exec.Command(found.Path, piListArgs...)
	cmd.Env = env
	cmd.Dir = os.TempDir()
	procgroup.Configure(cmd)
	c, err := pirpc.Start(cmd)
	if err != nil {
		return nil, err
	}
	defer func() {
		_ = c.CloseStdin()
		select {
		case <-c.Done():
		case <-time.After(5 * time.Second):
			_ = procgroup.Kill(c.Pid())
			<-c.Done()
		}
	}()
	data, err := c.Call(ctx, "get_available_models", nil)
	if err != nil {
		return nil, err
	}
	models, err := picli.ParseModels(data)
	if err != nil {
		return nil, err
	}
	state := acpcli.LoggedOut
	if len(models) > 0 {
		state = acpcli.LoggedIn
	}
	e.piLogin.Store(state)
	return models, nil
}

// PiLoginState is the last login conclusion for Pi (acpcli.LoggedIn or LoggedOut), kept by the read of its model list
// (PiModels); empty when there is none yet. Pi has a login per model provider; it counts as logged in when it lists at
// least one model it can run.
func (e *Executor) PiLoginState() string {
	s, _ := e.piLogin.Load().(string)
	return s
}

// RemoveRetiredPiDirs deletes the Pi directory each Agent had before Pi was installed separately
// (<work root>/agents/<id>/pi, holding the model credentials the platform wrote for it, auth.json, and models.json):
// Pi now uses its own agent directory. It returns how many it deleted. An Agent's directory is also cleared when its
// runtime next starts; this sweep reaches the Agents that never start again.
func (e *Executor) RemoveRetiredPiDirs() (int, error) {
	dirs, err := filepath.Glob(filepath.Join(e.o.WorkRoot, "agents", "*", "pi"))
	if err != nil {
		return 0, err
	}
	removed := 0
	for _, d := range dirs {
		info, err := os.Lstat(d)
		if err != nil || !info.IsDir() {
			continue
		}
		if err := os.RemoveAll(d); err != nil {
			return removed, err
		}
		removed++
	}
	return removed, nil
}
