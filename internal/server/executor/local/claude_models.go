package local

import (
	"context"
	"errors"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"time"

	"loop-now/internal/procgroup"
	"loop-now/internal/server/executor/local/ccstream"
	"loop-now/internal/server/modelcatalog"
)

// claudeListArgs start a claude that only answers questions: no session kept, no tools, no MCP servers, no hooks, no
// memory, no browser. The person's own settings do count (a turn runs with them, and they can change what is offered:
// availableModels, ANTHROPIC_DEFAULT_OPUS_MODEL); a project's do not. There is no --model: a claude started with one it
// does not know adds that name to its list.
var claudeListArgs = []string{"-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--no-session-persistence",
	"--setting-sources", "user", "--settings", claudeTextSettings, "--strict-mcp-config", "--mcp-config", `{"mcpServers":{}}`,
	"--tools", "", "--disable-slash-commands", "--system-prompt", "Model list.", "--no-chrome"}

const (
	// claudeListDirPrefix starts the name of the empty temporary folder it runs in.
	claudeListDirPrefix = "loop-now-models-"
	// claudeListTimeout ends a read of the list with its sizes, claudeSizeTimeout the wait for one size (it takes about
	// 0.3 s, also without a network).
	claudeListTimeout = time.Minute
	claudeSizeTimeout = 15 * time.Second
)

// claudeSizes are the context windows of the models of one version of Claude Code, by model id (0: it does not say).
type claudeSizes struct {
	mu      sync.Mutex
	version string
	windows map[string]int
}

// of returns the sizes known for a version, for the caller to keep; those of another version are forgotten.
func (s *claudeSizes) of(version string) map[string]int {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.windows == nil || s.version != version {
		s.version, s.windows = version, map[string]int{}
	}
	return maps.Clone(s.windows)
}

func (s *claudeSizes) add(version, model string, window int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.version == version {
		s.windows[model] = window
	}
}

// ClaudeModels reads the models the claude on this computer offers its login, for the model catalog, from one
// short-lived process and without a model request. list is given the catalog as soon as Claude Code has answered, with
// the sizes known so far, and once more when it has said the missing ones: the list does not have them, so each is asked
// once per model and version of the CLI. The error is for a claude that gives no list of an account: it is not
// installed, not logged in, or too old.
func (e *Executor) ClaudeModels(ctx context.Context, list func(modelcatalog.Provider)) error {
	bin, err := e.claudeBinary(ctx)
	if err != nil {
		return err
	}
	home, err := e.o.RealHome()
	if err != nil || !filepath.IsAbs(home) {
		return errors.New("the real home directory cannot be read")
	}
	dir, err := os.MkdirTemp(e.o.TextTempDir, claudeListDirPrefix)
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	ctx, cancel := context.WithTimeout(ctx, claudeListTimeout)
	defer cancel()
	cmd := exec.Command(bin, claudeListArgs...)
	cmd.Env = claudeEnv(e.claudeHelperEnv(ctx, home))
	cmd.Dir = dir
	procgroup.Configure(cmd)
	c, err := ccstream.Start(cmd, ccstream.Options{Kill: procgroup.Kill})
	if err != nil {
		return err
	}
	_ = procgroup.Started(cmd)
	defer func() {
		_ = c.CloseStdin()
		grace := 5 * time.Second
		if ctx.Err() != nil {
			grace = 0 // it did not answer in time
		}
		select {
		case <-c.Done():
		case <-time.After(grace):
			_ = procgroup.Kill(c.Pid())
			<-c.Done()
		}
	}()
	answer, err := c.Models(ctx)
	switch {
	case err != nil:
		return err
	case answer.LoggedOut:
		return errors.New("Claude Code is not logged in: it lists no models of an account")
	case len(answer.Models) == 0:
		return errors.New("this version of Claude Code does not list its models")
	}
	rows := make([]modelcatalog.ClaudeCodeModel, 0, len(answer.Models))
	for _, m := range answer.Models {
		rows = append(rows, modelcatalog.ClaudeCodeModel{ID: m.Value, Resolved: m.ResolvedModel, Name: m.DisplayName, Efforts: m.Efforts})
	}
	sizes := e.claudeSizes.of(answer.Version)
	give := func() []string {
		p := modelcatalog.ClaudeCodeProvider(rows)
		var missing []string
		for i, m := range p.Models {
			window, known := sizes[m.ID]
			if !known {
				missing = append(missing, m.ID)
			}
			p.Models[i].ContextWindow = window
		}
		list(p)
		return missing
	}
	learned := false
	for _, id := range give() {
		asking, cancel := context.WithTimeout(ctx, claudeSizeTimeout)
		window, err := c.ContextWindow(asking, id)
		cancel()
		if err != nil {
			e.log.Debug("Claude Code did not say the size of a model's context; it is asked at the next read", "model", id, "err", err)
			break
		}
		sizes[id], learned = window, true
		e.claudeSizes.add(answer.Version, id, window)
	}
	if learned {
		give()
	}
	return nil
}
