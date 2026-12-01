// Package picli finds the Pi installed on the person's computer and reads what it says about itself: its version and
// the models it lists. Pi runs with its own login and configuration, kept in its agent directory (PI_CODING_AGENT_DIR,
// else ~/.pi/agent): the platform never reads Pi's auth.json or models.json and keeps no model keys for it.
package picli

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"

	"loop-now/internal/server/acpcli"
)

// ErrNotFound means pi is not on the PATH of the person's login shell.
var ErrNotFound = errors.New("pi is not on the login shell's PATH")

// Found is where pi was found: Path is the executable with symlinks resolved, Dir the directory of the login shell's
// PATH it was found in. An npm install of pi is a script that starts with `#!/usr/bin/env node`; the node it was
// installed with is usually in Dir too (Homebrew, nvm, the npm prefix), so Dir goes on the PATH pi runs with.
type Found struct {
	Path, Dir string
}

// names are the executable names to look for: on Windows a global npm install is pi.cmd, an installer's is pi.exe.
func names() []string {
	if runtime.GOOS == "windows" {
		return []string{"pi.exe", "pi.cmd"}
	}
	return []string{"pi"}
}

// Find looks for pi in dirs (the PATH of the person's login shell) in order.
func Find(dirs []string) (Found, error) {
	for _, dir := range dirs {
		if dir == "" || !filepath.IsAbs(dir) {
			continue
		}
		for _, name := range names() {
			p := filepath.Join(dir, name)
			info, err := os.Stat(p)
			if err != nil || !info.Mode().IsRegular() || (runtime.GOOS != "windows" && info.Mode().Perm()&0o111 == 0) {
				continue
			}
			real, err := filepath.EvalSymlinks(p)
			if err != nil {
				continue
			}
			return Found{Path: real, Dir: dir}, nil
		}
	}
	return Found{}, ErrNotFound
}

// AgentDir is Pi's agent directory, where it keeps its login, models and settings: PI_CODING_AGENT_DIR from the
// server's environment when it is an absolute path, else .pi/agent in the person's real home.
func AgentDir(getenv func(string) string, realHome string) string {
	if d := getenv("PI_CODING_AGENT_DIR"); d != "" && filepath.IsAbs(d) {
		return d
	}
	return filepath.Join(realHome, ".pi", "agent")
}

// PathWith returns path (directories) with dir added at the end when it is not in it yet.
func PathWith(path []string, dir string) []string {
	if dir == "" || slices.Contains(path, dir) {
		return path
	}
	return append(slices.Clone(path), dir)
}

// EnvOptions is the environment for running pi outside an Agent (--version, the model list).
type EnvOptions struct {
	// Home is HOME (the person's real home) and AgentDir is PI_CODING_AGENT_DIR.
	Home, AgentDir, User string
	Path                 []string
	// Extra are other variables (K=V), such as the passed-through LANG; they do not override the fields above.
	Extra []string
}

// Env builds the environment for running pi's own commands from scratch.
func Env(o EnvOptions) []string {
	env := []string{"HOME=" + o.Home, "PATH=" + strings.Join(o.Path, string(os.PathListSeparator)), "PI_CODING_AGENT_DIR=" + o.AgentDir}
	if o.User != "" {
		env = append(env, "USER="+o.User, "LOGNAME="+o.User)
	}
	for _, kv := range o.Extra {
		switch k, _, _ := strings.Cut(kv, "="); k {
		case "HOME", "PATH", "USER", "LOGNAME", "PI_CODING_AGENT_DIR":
		default:
			env = append(env, kv)
		}
	}
	return env
}

// Version runs pi --version and returns its version number.
func Version(ctx context.Context, bin string, env []string) (string, error) {
	return acpcli.Version(ctx, bin, env)
}

// AtLeast reports whether version is min or newer.
func AtLeast(version, min string) bool { return acpcli.AtLeast(version, min) }

// thinkingLevels are Pi's thinking levels, lowest first.
var thinkingLevels = []string{"off", "minimal", "low", "medium", "high", "xhigh", "max"}

// Model is one model Pi lists, with the thinking levels Pi offers for it.
type Model struct {
	Provider, ID, Name   string
	Reasoning            bool
	ThinkingLevels       []string
	DefaultThinkingLevel string
	ContextWindow        int
	MaxTokens            int
	Input                []string
}

// rawModel is a model as Pi's RPC get_available_models returns it (Pi's Model object); the fields Loop Now does not
// use are left out.
type rawModel struct {
	ID            string                      `json:"id"`
	Name          string                      `json:"name"`
	Provider      string                      `json:"provider"`
	Type          string                      `json:"type"`
	Reasoning     bool                        `json:"reasoning"`
	Input         []string                    `json:"input"`
	ContextWindow float64                     `json:"contextWindow"`
	MaxTokens     float64                     `json:"maxTokens"`
	LevelMap      map[string]*json.RawMessage `json:"thinkingLevelMap"`
}

// ParseModels reads the answer of Pi's RPC get_available_models: {"models": [...]}. Models that are not chat models
// (image or classifier models Pi lists for its codemode) are left out, as is anything without a provider or an id.
func ParseModels(data []byte) ([]Model, error) {
	var raw struct {
		Models []rawModel `json:"models"`
	}
	if err := json.Unmarshal(data, &raw); err != nil {
		return nil, fmt.Errorf("parse the models Pi lists: %w", err)
	}
	out := []Model{}
	for _, m := range raw.Models {
		if m.Provider == "" || m.ID == "" || (m.Type != "" && m.Type != "chat") {
			continue
		}
		levels := Levels(m.Reasoning, m.LevelMap)
		name := m.Name
		if name == "" {
			name = m.ID
		}
		input := m.Input
		if input == nil {
			input = []string{}
		}
		out = append(out, Model{Provider: m.Provider, ID: m.ID, Name: name, Reasoning: m.Reasoning, ThinkingLevels: levels,
			DefaultThinkingLevel: clamp(levels, "medium"), ContextWindow: int(m.ContextWindow), MaxTokens: int(m.MaxTokens), Input: input})
	}
	return out, nil
}

// Levels are the thinking levels Pi offers for a model, as Pi decides them (getSupportedThinkingLevels, the same in Pi
// 1.4 and 1.7): only off without reasoning; otherwise each level the model's thinkingLevelMap does not map to null,
// with xhigh and max only when the map names them.
func Levels(reasoning bool, levelMap map[string]*json.RawMessage) []string {
	if !reasoning {
		return []string{"off"}
	}
	var out []string
	for _, level := range thinkingLevels {
		mapped, named := levelMap[level]
		if named && (mapped == nil || string(*mapped) == "null") {
			continue
		}
		if (level == "xhigh" || level == "max") && !named {
			continue
		}
		out = append(out, level)
	}
	return out
}

// clamp is the level Pi uses for want on a model with these levels (clampThinkingLevel): want itself, else the next
// higher level it offers, else the next lower one.
func clamp(levels []string, want string) string {
	if slices.Contains(levels, want) {
		return want
	}
	i := slices.Index(thinkingLevels, want)
	for _, l := range thinkingLevels[i+1:] {
		if slices.Contains(levels, l) {
			return l
		}
	}
	for j := i - 1; j >= 0; j-- {
		if slices.Contains(levels, thinkingLevels[j]) {
			return thinkingLevels[j]
		}
	}
	if len(levels) > 0 {
		return levels[0]
	}
	return "off"
}
