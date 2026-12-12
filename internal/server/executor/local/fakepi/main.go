// Command fakepi is a test double that simulates the subset of the Pi CLI/RPC the platform uses (written from the Pi
// 1.1.0 source; --version reports 1.5.1, the oldest version the platform supports, by default; FAKEPI_VERSION changes
// it, and a release laid out by fakerelease plays its own). get_available_models lists defaultModels, or the JSON array in the file FAKEPI_MODELS names (read at each call).
// Reply behavior is controlled by '!' directives in the prompt text, see README.md.
package main

import (
	"bufio"
	"bytes"
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"loop-now/internal/testutil/fakerelease"
)

const defaultVersion = "1.5.1"

// released is the version of the release this process was started from, read once (see fakerelease.Version).
var released = fakerelease.Version()

// version is the version it plays: its release's, else FAKEPI_VERSION, else defaultVersion.
func version() string {
	if released != "" {
		return released
	}
	if v := os.Getenv("FAKEPI_VERSION"); v != "" {
		return v
	}
	return defaultVersion
}

// neutral is the neutral mode used when FAKEPI_NEUTRAL=1 (for screenshots): replies do not carry the
// “本轮运行ID” ("Run ID for this turn") line the platform adds and do not echo directive words.
var neutral bool

func main() {
	os.Exit(run(os.Args[1:]))
}

type options struct {
	thinking           string
	version            bool
	mode               string
	session            string
	fork               string
	sessionDir         string
	noSession          bool
	provider           string
	model              string
	skills             []string
	appendSystemPrompt []string
	extensions         []string
	export             string   // --export <session file>
	positional         []string // arguments other than options (the output path of --export)
}

// parseArgs parses the arguments; unknown arguments are ignored (as in Pi, an unknown --flag swallows the non-option
// value after it).
func parseArgs(args []string) options {
	var o options
	next := func(i *int) (string, bool) {
		if *i+1 < len(args) {
			*i++
			return args[*i], true
		}
		return "", false
	}
	for i := 0; i < len(args); i++ {
		switch a := args[i]; a {
		case "--version", "-v":
			o.version = true
		case "--mode":
			o.mode, _ = next(&i)
		case "--session":
			o.session, _ = next(&i)
		case "--fork":
			o.fork, _ = next(&i)
		case "--session-dir":
			o.sessionDir, _ = next(&i)
		case "--no-session":
			o.noSession = true
		case "--provider":
			o.provider, _ = next(&i)
		case "--model":
			o.model, _ = next(&i)
		case "--thinking":
			o.thinking, _ = next(&i)
		case "--skill":
			if v, ok := next(&i); ok {
				o.skills = append(o.skills, v)
			}
		case "-e":
			if v, ok := next(&i); ok {
				o.extensions = append(o.extensions, v)
			}
		case "--append-system-prompt":
			if v, ok := next(&i); ok {
				o.appendSystemPrompt = append(o.appendSystemPrompt, v)
			}
		case "--export":
			o.export, _ = next(&i)
		case "--no-approve", "--offline", "--no-skills", "--no-extensions", "--no-mcp", "--no-prompt-templates", "--no-themes", "--no-context-files":
			// accepted but not handled
		default:
			if strings.HasPrefix(a, "--") && !strings.Contains(a, "=") &&
				i+1 < len(args) && !strings.HasPrefix(args[i+1], "-") {
				i++
			} else if !strings.HasPrefix(a, "-") {
				o.positional = append(o.positional, a)
			}
		}
	}
	return o
}

func run(args []string) int {
	neutral = os.Getenv("FAKEPI_NEUTRAL") == "1"
	o := parseArgs(args)
	if o.version {
		fmt.Println(version())
		return 0
	}
	if o.export != "" {
		return exportFile(o)
	}
	if o.mode != "rpc" {
		fmt.Fprintln(os.Stderr, "fakepi: only --mode rpc is supported")
		return 2
	}
	cwd, _ := os.Getwd()
	if p := os.Getenv("FAKEPI_DUMP"); p != "" {
		if err := dump(p, args, cwd); err != nil {
			fmt.Fprintf(os.Stderr, "fakepi: write FAKEPI_DUMP: %v\n", err)
			return 1
		}
	}
	sess, err := openSession(o, cwd)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		return 1
	}
	if o.thinking == "" {
		o.thinking = "off"
	}
	s := &server{opts: o, sess: sess, uiResp: make(chan map[string]any, 4)}
	for _, ext := range o.extensions {
		if filepath.Base(ext) != "pi-permission-gate.mjs" {
			continue
		}
		// As the real gate: without its settings Pi does not start.
		mode, nonce := os.Getenv("LOOP_NOW_PERMISSION_MODE"), os.Getenv("LOOP_NOW_PERMISSION_NONCE")
		if (mode != "supervised" && mode != "accept_edits" && mode != "auto") || len(nonce) < 16 {
			fmt.Fprintln(os.Stderr, "Loop Now permission gate: unknown permission mode or missing nonce")
			return 78
		}
		s.gate, s.gateMode = "loop-now:permission:"+nonce, mode
	}
	br := bufio.NewReader(os.Stdin)
	for {
		line, err := br.ReadBytes('\n')
		if len(bytes.TrimSpace(line)) > 0 {
			s.handle(line)
		}
		if err != nil {
			for _, answer := range s.atExit {
				answer()
			}
			return 0 // exit once stdin ends
		}
	}
}

func dump(path string, args []string, cwd string) error {
	env := map[string]string{}
	for _, kv := range os.Environ() {
		k, v, _ := strings.Cut(kv, "=")
		env[k] = v
	}
	if args == nil {
		args = []string{}
	}
	var systemPrompt strings.Builder
	for _, path := range parseArgs(args).appendSystemPrompt {
		content, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		systemPrompt.Write(content)
	}
	b, err := json.MarshalIndent(map[string]any{"args": args, "env": env, "cwd": cwd, "systemPrompt": systemPrompt.String()}, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, b, 0o600)
}

// ---- Session file ----

type session struct {
	file      string // empty means not persisted
	id        string
	cwd       string // the folder the session works in
	headerCwd string // the cwd its file's header names
	flushed   bool   // whether the file is already on disk
	lastID    string
	messages  int
	// users counts the user messages since the session was last compacted (all of them when it never was).
	users     int
	compacted bool
}

// context is the context of the session's next model call (!context): 10000 tokens for each user message, a compaction
// leaving 1000 for all before it.
func (s *session) context() int64 {
	if s.compacted {
		return 1000 + 10000*int64(s.users)
	}
	return 10000 * int64(s.users)
}

// compactedNow keeps a manual compaction in the session file, as Pi does (a compaction entry).
func (s *session) compactedNow(tokensBefore int64) {
	s.users, s.compacted = 0, true
	if s.file == "" || !s.flushed {
		return
	}
	id := shortID()
	var parent any
	if s.lastID != "" {
		parent = s.lastID
	}
	line, _ := json.Marshal(map[string]any{"type": "compaction", "id": id, "parentId": parent, "timestamp": isoNow(), "summary": "fakepi summary",
		"firstKeptEntryId": s.lastID, "tokensBefore": tokensBefore})
	if f, err := os.OpenFile(s.file, os.O_WRONLY|os.O_APPEND, 0o600); err == nil {
		_, _ = f.Write(append(line, '\n'))
		_ = f.Close()
		s.lastID = id
	}
}

func openSession(o options, cwd string) (*session, error) {
	s := &session{cwd: cwd}
	switch {
	case o.noSession:
		s.id = newUUIDv7()
	case o.session != "":
		p, err := filepath.Abs(o.session)
		if err != nil {
			return nil, err
		}
		if _, err := os.Stat(p); err != nil {
			return nil, fmt.Errorf("session file does not exist: %s", p)
		}
		s.file, s.flushed = p, true
		if err := s.load(); err != nil {
			return nil, err
		}
		// As in Pi 1.7.0, a session opened by its file works in the folder its header names, not in the folder Pi was
		// started in; when that folder is gone Pi refuses to start (outside its interactive mode).
		if s.headerCwd != "" {
			if info, err := os.Stat(s.headerCwd); err != nil || !info.IsDir() {
				return nil, fmt.Errorf("Stored session working directory does not exist: %s\nSession file: %s\nCurrent working directory: %s", s.headerCwd, p, cwd)
			}
			s.cwd = s.headerCwd
		}
	default:
		dir := o.sessionDir
		if dir == "" {
			dir = defaultSessionDir(cwd)
		}
		dir, err := filepath.Abs(dir)
		if err != nil {
			return nil, err
		}
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return nil, err
		}
		s.id = newUUIDv7()
		now := time.Now().UTC()
		ts := now.Format("2006-01-02T15-04-05") + fmt.Sprintf("-%03dZ", now.Nanosecond()/1e6)
		s.file = filepath.Join(dir, ts+"_"+s.id+".jsonl")
	}
	if o.fork != "" && !o.noSession && o.session == "" {
		data, err := os.ReadFile(o.fork)
		if err != nil {
			return nil, err
		}
		lines := bytes.Split(bytes.TrimSpace(data), []byte{'\n'})
		if len(lines) == 0 {
			return nil, fmt.Errorf("the fork source is empty")
		}
		var head map[string]any
		if json.Unmarshal(lines[0], &head) != nil || head["type"] != "session" {
			return nil, fmt.Errorf("the fork source is invalid")
		}
		head["id"] = s.id
		head["cwd"] = cwd
		head["parentSession"] = o.fork
		lines[0], err = json.Marshal(head)
		if err != nil {
			return nil, err
		}
		copy := append(bytes.Join(lines, []byte{'\n'}), '\n')
		if err = os.WriteFile(s.file, copy, 0o600); err != nil {
			return nil, err
		}
		s.flushed = true
		if err = s.load(); err != nil {
			return nil, err
		}
	}
	return s, nil
}

// load reads the header id, the last entry id and the message count of an existing session file.
func (s *session) load() error {
	b, err := os.ReadFile(s.file)
	if err != nil {
		return err
	}
	for _, line := range bytes.Split(b, []byte{'\n'}) {
		var e struct {
			Type    string `json:"type"`
			ID      string `json:"id"`
			Cwd     string `json:"cwd"`
			Message struct {
				Role string `json:"role"`
			} `json:"message"`
		}
		if json.Unmarshal(line, &e) != nil {
			continue
		}
		if e.Type == "session" {
			s.id, s.headerCwd = e.ID, e.Cwd
			continue
		}
		s.lastID = e.ID
		switch {
		case e.Type == "compaction":
			s.users, s.compacted = 0, true
		case e.Type == "message":
			s.messages++
			if e.Message.Role == "user" {
				s.users++
			}
		}
	}
	if s.id == "" {
		base := strings.TrimSuffix(filepath.Base(s.file), ".jsonl")
		if _, after, ok := strings.Cut(base, "_"); ok {
			base = after
		}
		s.id = base
	}
	return nil
}

func defaultSessionDir(cwd string) string {
	if d := os.Getenv("PI_CODING_AGENT_SESSION_DIR"); d != "" {
		return d
	}
	agentDir := os.Getenv("PI_CODING_AGENT_DIR")
	if agentDir == "" {
		home, _ := os.UserHomeDir()
		agentDir = filepath.Join(home, ".pi", "agent")
	}
	safe := strings.TrimPrefix(cwd, "/")
	safe = strings.NewReplacer("/", "-", "\\", "-", ":", "-").Replace(safe)
	return filepath.Join(agentDir, "sessions", "--"+safe+"--")
}

// append appends one message entry; the first write creates the file and writes the session header.
func (s *session) append(msg map[string]any) error {
	s.messages++
	if msg["role"] == "user" {
		s.users++
	}
	if s.file == "" {
		return nil
	}
	if !s.flushed {
		f, err := os.OpenFile(s.file, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
		if err != nil {
			return err
		}
		hdr, _ := json.Marshal(map[string]any{
			"type": "session", "version": 3, "id": s.id, "timestamp": isoNow(), "cwd": s.cwd,
		})
		_, err = f.Write(append(hdr, '\n'))
		if cerr := f.Close(); err == nil {
			err = cerr
		}
		if err != nil {
			return err
		}
		s.flushed = true
	}
	id := shortID()
	var parent any
	if s.lastID != "" {
		parent = s.lastID
	}
	line, _ := json.Marshal(map[string]any{
		"type": "message", "id": id, "parentId": parent, "timestamp": isoNow(), "message": msg,
	})
	f, err := os.OpenFile(s.file, os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return err
	}
	_, err = f.Write(append(line, '\n'))
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	s.lastID = id
	return err
}

// ---- RPC ----

type server struct {
	opts  options
	outMu sync.Mutex

	mu   sync.Mutex
	sess *session
	cur  *turnRun

	// atExit are answers held until stdin ends (FAKEPI_COMMANDS_AT_EXIT); only the read loop touches it.
	atExit []func()

	// Sum of all usage this process has reported, for get_session_stats.
	statsMu sync.Mutex
	stats   sessionStats

	// uiResp receives extension_ui_response (!ask and the permission gate wait for it).
	uiResp chan map[string]any

	// gate is the dialog title of Loop Now's permission gate when it was loaded (-e .../pi-permission-gate.mjs with
	// LOOP_NOW_PERMISSION_MODE and LOOP_NOW_PERMISSION_NONCE), and gateMode its mode; empty without it.
	gate, gateMode string
}

type sessionStats struct {
	input, output, cacheRead, cacheWrite int64
	userMessages, assistantMessages      int
	toolCalls, toolResults               int
}

// addUsage adds one usage report to the session stats.
func (s *server) addUsage(u usageSpec) {
	s.statsMu.Lock()
	defer s.statsMu.Unlock()
	s.stats.input += u.input
	s.stats.output += u.output
	s.stats.cacheRead += u.cacheRead
	s.stats.cacheWrite += u.cacheWrite
}

func (s *server) count(f func(*sessionStats)) {
	s.statsMu.Lock()
	defer s.statsMu.Unlock()
	f(&s.stats)
}

// sessionStatsData returns the stats in the shape of Pi 1.1.0's SessionStats (dist/core/agent-session.d.ts).
func (s *server) sessionStatsData() map[string]any {
	s.statsMu.Lock()
	st := s.stats
	s.statsMu.Unlock()
	s.mu.Lock()
	file, id := s.sess.file, s.sess.id
	s.mu.Unlock()
	out := map[string]any{
		"sessionId": id, "userMessages": st.userMessages, "assistantMessages": st.assistantMessages,
		"toolCalls": st.toolCalls, "toolResults": st.toolResults,
		"totalMessages": st.userMessages + st.assistantMessages + st.toolResults,
		"tokens": map[string]any{"input": st.input, "output": st.output, "cacheRead": st.cacheRead, "cacheWrite": st.cacheWrite,
			"total": st.input + st.output + st.cacheRead + st.cacheWrite},
		"cost": 0,
	}
	if file != "" {
		out["sessionFile"] = file
	}
	return out
}

type turnRun struct {
	abortCh     chan struct{}
	abortOnce   sync.Once
	done        chan struct{}
	ignoreAbort bool
	dir         directives
}

func (r *turnRun) aborted() bool {
	select {
	case <-r.abortCh:
		return true
	default:
		return false
	}
}

// held waits while FAKEPI_HOLD_FILE names a file that does not exist, so a test decides when a turn goes on to its
// reply instead of racing a fixed duration; abort interrupts the wait, and then it returns true.
func (r *turnRun) held() bool {
	path := os.Getenv("FAKEPI_HOLD_FILE")
	if path == "" {
		return false
	}
	tick := time.NewTicker(10 * time.Millisecond)
	defer tick.Stop()
	for {
		if _, err := os.Stat(path); err == nil {
			return false
		}
		select {
		case <-r.abortCh:
			return true
		case <-tick.C:
		}
	}
}

// sleep can be interrupted by abort; it returns true when interrupted.
func (r *turnRun) sleep(d time.Duration) bool {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-t.C:
		return false
	case <-r.abortCh:
		return true
	}
}

type response struct {
	ID      json.RawMessage `json:"id,omitempty"`
	Type    string          `json:"type"`
	Command string          `json:"command"`
	Success bool            `json:"success"`
	Data    any             `json:"data,omitempty"`
	Error   string          `json:"error,omitempty"`
}

func (s *server) emit(v any) {
	b, err := json.Marshal(v)
	if err != nil {
		fmt.Fprintf(os.Stderr, "fakepi: encode output: %v\n", err)
		return
	}
	s.outMu.Lock()
	defer s.outMu.Unlock()
	_, _ = os.Stdout.Write(append(b, '\n'))
}

func (s *server) ok(id json.RawMessage, cmd string, data any) {
	s.emit(response{ID: id, Type: "response", Command: cmd, Success: true, Data: data})
}

func (s *server) fail(id json.RawMessage, cmd, msg string) {
	s.emit(response{ID: id, Type: "response", Command: cmd, Success: false, Error: msg})
}

func (s *server) handle(line []byte) {
	var cmd struct {
		ID                 json.RawMessage   `json:"id"`
		Type               string            `json:"type"`
		Message            string            `json:"message"`
		Images             []json.RawMessage `json:"images"`
		Level              string            `json:"level"`
		CustomInstructions string            `json:"customInstructions"`
		Provider           string            `json:"provider"`
		ModelID            string            `json:"modelId"`
	}
	if err := json.Unmarshal(line, &cmd); err != nil {
		s.fail(nil, "parse", "Failed to parse command: "+err.Error())
		return
	}
	switch cmd.Type {
	case "set_thinking_level":
		if barrier := os.Getenv("FAKEPI_THINKING_BARRIER"); barrier != "" && cmd.Level == "high" {
			_ = os.WriteFile(barrier+".ready", []byte("ready"), 0600)
			deadline := time.Now().Add(10 * time.Second)
			for time.Now().Before(deadline) {
				if _, e := os.Stat(barrier + ".release"); e == nil {
					break
				}
				time.Sleep(5 * time.Millisecond)
			}
		}
		s.mu.Lock()
		s.opts.thinking = cmd.Level
		s.mu.Unlock()
		s.ok(cmd.ID, "set_thinking_level", nil)
	case "set_model":
		// As Pi does, a model the provider does not have is refused; while the file FAKEPI_REFUSE_SET_MODEL names exists,
		// every model is.
		_, refuse := os.Stat(os.Getenv("FAKEPI_REFUSE_SET_MODEL"))
		if os.Getenv("FAKEPI_REFUSE_SET_MODEL") != "" && refuse == nil || cmd.Provider != s.provider() || cmd.ModelID == "" {
			s.fail(cmd.ID, "set_model", "Model not found: "+cmd.Provider+"/"+cmd.ModelID)
			break
		}
		s.mu.Lock()
		s.opts.model = cmd.ModelID
		s.mu.Unlock()
		s.ok(cmd.ID, "set_model", map[string]any{"id": cmd.ModelID, "provider": cmd.Provider, "api": "fakepi"})
	case "get_state":
		s.ok(cmd.ID, "get_state", s.state())
	case "get_available_models":
		models, err := availableModels()
		if err != nil {
			s.fail(cmd.ID, cmd.Type, err.Error())
			break
		}
		s.ok(cmd.ID, "get_available_models", map[string]any{"models": models})
	case "get_commands":
		answer := func() { s.ok(cmd.ID, "get_commands", map[string]any{"commands": s.commands()}) }
		if os.Getenv("FAKEPI_COMMANDS_AT_EXIT") == "1" {
			// The answer arrives as the platform stops the process: right before exiting.
			s.atExit = append(s.atExit, answer)
			break
		}
		answer()
	case "prompt":
		s.prompt(cmd.ID, cmd.Message, cmd.Images)
	case "compact":
		s.compact(cmd.ID, cmd.CustomInstructions)
	case "abort":
		s.abort(cmd.ID)
	case "clear_queue":
		s.ok(cmd.ID, "clear_queue", map[string]any{"steering": []string{}, "followUp": []string{}})
	case "get_session_stats":
		s.ok(cmd.ID, "get_session_stats", s.sessionStatsData())
	case "extension_ui_response":
		var resp map[string]any
		_ = json.Unmarshal(line, &resp)
		select {
		case s.uiResp <- resp:
		default:
		}
	default:
		s.fail(cmd.ID, cmd.Type, "Unknown command: "+cmd.Type)
	}
}

// defaultModels are the models fakepi lists unless FAKEPI_MODELS says otherwise: Pi's Model objects, with the fields
// the platform reads.
var defaultModels = []map[string]any{
	{"id": "claude-sonnet-4-5", "name": "Claude Sonnet 4.5", "provider": "anthropic", "api": "anthropic-messages", "reasoning": true,
		"input": []string{"text", "image"}, "contextWindow": 200000, "maxTokens": 64000},
	{"id": "claude-haiku-4-5", "name": "Claude Haiku 4.5", "provider": "anthropic", "api": "anthropic-messages", "reasoning": true,
		"input": []string{"text", "image"}, "contextWindow": 200000, "maxTokens": 64000},
	{"id": "gpt-6.1-sol", "name": "GPT-6.1 Sol", "provider": "openai-codex", "api": "openai-codex-responses", "reasoning": true,
		"input": []string{"text", "image"}, "contextWindow": 500000, "maxTokens": 128000, "thinkingLevelMap": map[string]any{"minimal": nil, "xhigh": "xhigh"}},
	{"id": "gpt-6.2-astra", "name": "GPT-6.2 Astra", "provider": "openai-codex", "api": "openai-codex-responses", "reasoning": true,
		"input": []string{"text", "image"}, "contextWindow": 272000, "maxTokens": 128000, "thinkingLevelMap": map[string]any{"minimal": nil, "xhigh": "xhigh"}},
	{"id": "text-only-1", "name": "Text Only 1", "provider": "local-text", "api": "openai-completions", "reasoning": false,
		"input": []string{"text"}, "contextWindow": 32000, "maxTokens": 4096},
}

// availableModels is the answer of get_available_models.
func availableModels() (any, error) {
	path := os.Getenv("FAKEPI_MODELS")
	if path == "" {
		return defaultModels, nil
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var models []json.RawMessage
	if err := json.Unmarshal(b, &models); err != nil {
		return nil, err
	}
	return models, nil
}

func (s *server) state() map[string]any {
	s.mu.Lock()
	defer s.mu.Unlock()
	st := map[string]any{
		"thinkingLevel":         s.opts.thinking,
		"isStreaming":           s.cur != nil,
		"isCompacting":          false,
		"steeringMode":          "one-at-a-time",
		"followUpMode":          "one-at-a-time",
		"sessionId":             s.sess.id,
		"autoCompactionEnabled": true,
		"messageCount":          s.sess.messages,
		"pendingMessageCount":   0,
	}
	if s.sess.file != "" {
		st["sessionFile"] = s.sess.file
	}
	if s.opts.model != "" {
		st["model"] = map[string]any{"id": s.opts.model, "provider": s.provider(), "api": "fakepi"}
	}
	return st
}

func (s *server) provider() string {
	if s.opts.provider != "" {
		return s.opts.provider
	}
	return "fakepi"
}

func (s *server) modelID() string {
	if s.opts.model != "" {
		return s.opts.model
	}
	return "fakepi-model"
}

func (s *server) abort(id json.RawMessage) {
	s.mu.Lock()
	r := s.cur
	s.mu.Unlock()
	if r == nil {
		s.ok(id, "abort", nil)
		return
	}
	if r.ignoreAbort {
		return // !noabort: never respond
	}
	r.abortOnce.Do(func() { close(r.abortCh) })
	go func() {
		<-r.done // the turn or compaction has ended and Pi is back to idle
		s.ok(id, "abort", nil)
	}()
}

// compact simulates a manual compaction: the response comes after compaction_end; FAKEPI_COMPACT_DELAY can create a
// wait that can be cancelled.
func (s *server) compact(id json.RawMessage, instructions string) {
	s.mu.Lock()
	if s.cur != nil {
		s.mu.Unlock()
		s.fail(id, "compact", "Agent is already processing")
		return
	}
	r := &turnRun{abortCh: make(chan struct{}), done: make(chan struct{})}
	s.cur = r
	s.mu.Unlock()
	if capture := os.Getenv("FAKEPI_COMPACT_CAPTURE"); capture != "" {
		if err := os.WriteFile(capture, []byte(instructions), 0o600); err != nil {
			s.mu.Lock()
			s.cur = nil
			s.mu.Unlock()
			close(r.done)
			s.fail(id, "compact", err.Error())
			return
		}
	}
	s.emit(map[string]any{"type": "compaction_start", "reason": "manual"})
	go func() {
		aborted := false
		if delay, err := time.ParseDuration(os.Getenv("FAKEPI_COMPACT_DELAY")); err == nil && delay > 0 {
			aborted = r.sleep(delay)
		}
		aborted = aborted || r.aborted()
		before, after := int64(1000), int64(200)
		if value := os.Getenv("FAKEPI_COMPACT_TOKENS"); value != "" {
			_, _ = fmt.Sscanf(value, "%d,%d", &before, &after)
		}
		usage := &usageSpec{}
		if value := os.Getenv("FAKEPI_COMPACT_USAGE"); value != "" {
			usage = parseUsage(value)
		}
		// As in Pi, the response comes once the compaction is over and Pi is idle again: a prompt sent as soon as it
		// arrives is taken.
		idle := func() {
			s.mu.Lock()
			s.cur = nil
			s.mu.Unlock()
		}
		// FAKEPI_COMPACT_ERROR makes compact fail with this text (as in Pi: for example "Nothing to compact (session
		// too small)", "Already compacted").
		if fail := os.Getenv("FAKEPI_COMPACT_ERROR"); fail != "" && !aborted {
			s.emit(map[string]any{"type": "compaction_end", "reason": "manual", "aborted": false, "willRetry": false, "errorMessage": "Compaction failed: " + fail})
			idle()
			s.fail(id, "compact", fail)
		} else if aborted {
			// As in Pi: a cancelled compaction fails with "Compaction cancelled".
			s.emit(map[string]any{"type": "compaction_end", "reason": "manual", "aborted": true, "willRetry": false})
			idle()
			s.fail(id, "compact", "Compaction cancelled")
		} else {
			s.addUsage(*usage)
			s.mu.Lock()
			s.sess.compactedNow(before)
			s.mu.Unlock()
			s.emit(map[string]any{"type": "compaction_end", "reason": "manual", "aborted": false, "willRetry": false,
				"result": map[string]any{"summary": "fakepi summary", "firstKeptEntryId": shortID(), "tokensBefore": before, "estimatedTokensAfter": after,
					"usage": usage.wire(), "details": map[string]any{}}})
			idle()
			s.emit(response{ID: id, Type: "response", Command: "compact", Success: true,
				Data: map[string]any{"tokensBefore": before, "estimatedTokensAfter": after}})
		}
		close(r.done)
	}()
}

// exportFile simulates `pi --export <session file> [output]`: it reads the session file and writes HTML
// (FAKEPI_EXPORT_CONTENT, or default content containing the session's raw text). FAKEPI_EXPORT_FAIL makes it fail and
// exit like Pi; FAKEPI_EXPORT_ENV writes the environment variables into that file, so tests can check the environment
// used for export.
func exportFile(o options) int {
	data, err := os.ReadFile(o.export)
	if err != nil || os.Getenv("FAKEPI_EXPORT_FAIL") != "" {
		fmt.Fprintf(os.Stderr, "Error: File not found: %s\n", o.export)
		return 1
	}
	if p := os.Getenv("FAKEPI_EXPORT_ENV"); p != "" {
		if err := os.WriteFile(p, []byte(strings.Join(os.Environ(), "\n")), 0o600); err != nil {
			return 1
		}
	}
	if len(o.positional) == 0 {
		fmt.Fprintln(os.Stderr, "fakepi: --export needs an output path")
		return 2
	}
	content := os.Getenv("FAKEPI_EXPORT_CONTENT")
	if content == "" {
		content = "<!doctype html><title>fakepi session</title><pre>" + string(data) + "</pre>"
	}
	if err := os.WriteFile(o.positional[0], []byte(content), 0o600); err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		return 1
	}
	fmt.Println("Exported to: " + o.positional[0])
	return 0
}

func (s *server) prompt(id json.RawMessage, msg string, images []json.RawMessage) {
	d := parseDirectives(msg)
	// Explicit offline fixture control: hold ordinary reminder prompts as well as
	// directive-bearing prompts. Production Pi never reads this variable.
	if d.sleep == 0 {
		if delay, err := time.ParseDuration(os.Getenv("FAKEPI_PROMPT_DELAY")); err == nil && delay > 0 {
			d.sleep = delay
		}
	}
	s.mu.Lock()
	if s.cur != nil {
		s.mu.Unlock()
		s.fail(id, "prompt", "Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message.")
		return
	}
	if d.rejectPrompt {
		s.mu.Unlock()
		s.fail(id, "prompt", "rejected")
		return
	}
	if d.handled || s.extensionCommand(msg) {
		s.mu.Unlock()
		s.ok(id, "prompt", map[string]any{"disposition": "handled"})
		return
	}
	r := &turnRun{abortCh: make(chan struct{}), done: make(chan struct{}), ignoreAbort: d.noAbort, dir: d}
	s.cur = r
	s.mu.Unlock()
	// As in Pi: the response is sent before any event of the turn.
	s.ok(id, "prompt", map[string]any{"disposition": "started"})
	go s.runTurn(r, msg, d, images)
}

func (s *server) persist(d directives, msg map[string]any) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if d.noSession {
		s.sess.messages++
		return
	}
	if err := s.sess.append(msg); err != nil {
		fmt.Fprintf(os.Stderr, "fakepi: write the session file: %v\n", err)
	}
}

func (s *server) runTurn(r *turnRun, msg string, d directives, images []json.RawMessage) {
	aborted := false
	var produced []any

	s.emit(map[string]any{"type": "agent_start"})
	s.emit(map[string]any{"type": "turn_start"})
	content := textContent(msg)
	for _, image := range images {
		var v map[string]any
		if json.Unmarshal(image, &v) == nil {
			content = append(content, v)
		}
	}
	user := map[string]any{"role": "user", "content": content, "timestamp": nowMs()}
	s.emit(map[string]any{"type": "message_start", "message": user})
	s.emit(map[string]any{"type": "message_end", "message": user})
	s.persist(d, user)
	s.count(func(st *sessionStats) { st.userMessages++ })
	if d.context {
		s.mu.Lock()
		r.dir.usage = &usageSpec{input: s.sess.context(), output: 5}
		s.mu.Unlock()
	}

	// endAssistant ends an assistant message and records it.
	endAssistant := func(m map[string]any, toolResults []any) {
		s.countAssistant(m)
		s.emit(map[string]any{"type": "message_end", "message": m})
		s.persist(d, m)
		produced = append(produced, m)
		s.emit(map[string]any{"type": "turn_end", "message": m, "toolResults": nonNil(toolResults)})
	}

	if d.retry {
		s.emit(map[string]any{"type": "message_start", "message": s.assistant(nil, "pending", "")})
		sent, ab := s.streamText(r, "retry-attempt-1 failed output", d, false)
		if ab {
			aborted = true
			endAssistant(s.assistant(textContent(sent), "aborted", "Request was aborted"), nil)
		} else {
			retryErr := "fakepi: simulated retryable error (529 overloaded)"
			endAssistant(s.assistant(textContent(sent), "error", retryErr), nil)
			s.emit(map[string]any{"type": "agent_end", "messages": produced, "willRetry": true})
			s.emit(map[string]any{"type": "auto_retry_start", "attempt": 1, "maxAttempts": 3, "delayMs": 0, "errorMessage": retryErr})
			produced = nil
			s.emit(map[string]any{"type": "agent_start"})
			s.emit(map[string]any{"type": "turn_start"})
		}
	}

	for i, text := range d.steps {
		if aborted {
			break
		}
		// As Pi talks before a command: the text and the tool call in one assistant message, then the tool's run.
		s.emit(map[string]any{"type": "message_start", "message": s.assistant(nil, "pending", "")})
		sent, ab := s.streamText(r, text, d, false)
		if ab {
			aborted = true
			endAssistant(s.assistant(textContent(sent), "aborted", "Request was aborted"), nil)
			break
		}
		callID := fmt.Sprintf("step_%d", i+1)
		args := map[string]any{"command": fmt.Sprintf("echo %d", i+1)}
		call := map[string]any{"type": "toolCall", "id": callID, "name": "bash", "arguments": args}
		s.emit(s.update(map[string]any{"type": "toolcall_start", "contentIndex": 1, "id": callID, "toolName": "bash"}))
		s.emit(s.update(map[string]any{"type": "toolcall_end", "contentIndex": 1, "toolCall": call}))
		m := s.assistant(append(textContent(sent), call), "toolUse", "")
		s.countAssistant(m)
		s.count(func(st *sessionStats) { st.toolCalls++ })
		s.emit(map[string]any{"type": "message_end", "message": m})
		s.persist(d, m)
		produced = append(produced, m)
		result := map[string]any{"content": textContent("ok"), "details": map[string]any{}}
		s.emit(map[string]any{"type": "tool_execution_start", "toolCallId": callID, "toolName": "bash", "args": args})
		s.emit(map[string]any{"type": "tool_execution_end", "toolCallId": callID, "toolName": "bash", "result": result, "isError": false, "durationMs": 1})
		tr := map[string]any{"role": "toolResult", "toolCallId": callID, "toolName": "bash", "content": textContent("ok"), "details": map[string]any{}, "isError": false, "timestamp": nowMs(), "durationMs": 1}
		s.count(func(st *sessionStats) { st.toolResults++ })
		s.emit(map[string]any{"type": "message_start", "message": tr})
		s.emit(map[string]any{"type": "message_end", "message": tr})
		s.persist(d, tr)
		produced = append(produced, tr)
		s.emit(map[string]any{"type": "turn_end", "message": m, "toolResults": []any{tr}})
		s.emit(map[string]any{"type": "turn_start"})
	}

	if len(d.tools) > 0 && !aborted {
		var calls []any
		s.emit(map[string]any{"type": "message_start", "message": s.assistant(nil, "pending", "")})
		for i, tl := range d.tools {
			call := map[string]any{"type": "toolCall", "id": fmt.Sprintf("call_%d", i+1), "name": tl.name, "arguments": map[string]any{}}
			calls = append(calls, call)
			s.emit(s.update(map[string]any{"type": "toolcall_start", "contentIndex": i, "id": call["id"], "toolName": tl.name}))
			s.emit(s.update(map[string]any{"type": "toolcall_end", "contentIndex": i, "toolCall": call}))
		}
		m := s.assistant(calls, "toolUse", "")
		s.countAssistant(m)
		s.count(func(st *sessionStats) { st.toolCalls += len(calls) })
		s.emit(map[string]any{"type": "message_end", "message": m})
		s.persist(d, m)
		produced = append(produced, m)
		var results []any
		for i, tl := range d.tools {
			callID := fmt.Sprintf("call_%d", i+1)
			out := "ok"
			if tl.fail {
				out = "failed"
			}
			result := map[string]any{"content": textContent(out), "details": map[string]any{}}
			s.emit(map[string]any{"type": "tool_execution_start", "toolCallId": callID, "toolName": tl.name, "args": map[string]any{}})
			s.emit(map[string]any{"type": "tool_execution_end", "toolCallId": callID, "toolName": tl.name, "result": result, "isError": tl.fail, "durationMs": 1})
			tr := map[string]any{"role": "toolResult", "toolCallId": callID, "toolName": tl.name, "content": textContent(out), "details": map[string]any{}, "isError": tl.fail, "timestamp": nowMs(), "durationMs": 1}
			if d.toolUsage != nil {
				tr["usage"] = d.toolUsage.wire()
				s.addUsage(*d.toolUsage)
			}
			s.count(func(st *sessionStats) { st.toolResults++ })
			s.emit(map[string]any{"type": "message_start", "message": tr})
			s.emit(map[string]any{"type": "message_end", "message": tr})
			s.persist(d, tr)
			produced = append(produced, tr)
			results = append(results, tr)
		}
		s.emit(map[string]any{"type": "turn_end", "message": m, "toolResults": results})
		s.emit(map[string]any{"type": "turn_start"})
	}

	if len(d.bash) > 0 && !aborted {
		var outcomes []string
		aborted, outcomes = s.runBash(r, d, &produced)
		if !d.hasText && !aborted {
			d.text, d.hasText = strings.Join(outcomes, "; "), true
		}
	}

	if !aborted && d.ask != "" {
		// Extension dialog: send extension_ui_request, wait for the answer and write it into the reply text; give up
		// waiting on abort.
		req := map[string]any{"type": "extension_ui_request", "id": "ask-" + shortID(), "method": d.ask, "title": "fakepi asks"}
		if d.ask == "select" {
			req["options"] = []string{"staging", "production"}
		}
		s.emit(req)
		select {
		case resp := <-s.uiResp:
			answer := "answer cancelled"
			switch {
			case resp["cancelled"] == true:
			case resp["confirmed"] != nil:
				answer = fmt.Sprintf("answer confirmed=%v", resp["confirmed"])
			case resp["value"] != nil:
				answer = fmt.Sprintf("answer value=%v", resp["value"])
			}
			d.text, d.hasText = answer, true
		case <-r.abortCh:
			aborted = true
		}
	}

	if !aborted && d.compact != nil {
		s.emit(map[string]any{"type": "compaction_start", "reason": "threshold"})
		s.addUsage(*d.compact)
		s.emit(map[string]any{"type": "compaction_end", "reason": "threshold", "aborted": false, "willRetry": false,
			"result": map[string]any{"summary": "fakepi summary", "firstKeptEntryId": shortID(), "tokensBefore": 1000, "estimatedTokensAfter": 200,
				"usage": d.compact.wire(), "details": map[string]any{}}})
	}
	if !aborted && d.warm != nil {
		s.emitWarm(*d.warm)
	}

	if !aborted {
		s.emit(map[string]any{"type": "message_start", "message": s.assistant(nil, "pending", "")})
		reply := d.reply(msg)
		if d.showModel {
			s.mu.Lock()
			reply = "model=" + s.provider() + "/" + s.modelID() + " thinking=" + s.opts.thinking
			s.mu.Unlock()
		}
		if d.showCwd {
			reply = "cwd=" + s.sess.cwd
		}
		if d.showVersion {
			reply = "version=" + version()
		}
		if d.errorMsg != "" && !d.hasText {
			reply = "" // on error with no text given, output no content
		}
		sent, ab := s.streamText(r, reply, d, d.crash)
		switch {
		case ab:
			aborted = true
			endAssistant(s.assistant(textContent(sent), "aborted", "Request was aborted"), nil)
		case d.errorMsg != "":
			endAssistant(s.assistant(textContent(sent), "error", d.errorMsg), nil)
		default:
			endAssistant(s.assistant(textContent(sent), "stop", ""), nil)
			if d.retry {
				s.emit(map[string]any{"type": "auto_retry_end", "success": true, "attempt": 1})
			}
		}
	}

	s.emit(map[string]any{"type": "agent_end", "messages": nonNil(produced), "willRetry": false})
	settledAborted := aborted || (!r.ignoreAbort && r.aborted())
	// As in Pi: go back to idle first, then send agent_settled, so the client can send the next prompt as soon as it
	// receives it.
	s.mu.Lock()
	s.cur = nil
	s.mu.Unlock()
	s.emit(map[string]any{"type": "agent_settled", "aborted": settledAborted})
	close(r.done)
	if d.warmAfter != nil {
		time.Sleep(50 * time.Millisecond)
		s.emitWarm(*d.warmAfter)
	}
}

// runBash runs this turn's !bash calls in one assistant message. As in Pi, tool_execution_start comes first; then,
// when the permission gate is loaded, the gate asks (an input dialog titled with its marker; !review first sends its
// model review, and "yes" runs the call unasked). An approved call "runs"; a refused one ends with the reason as its
// error result. It returns whether the turn was aborted while waiting, and one outcome per call for the reply.
func (s *server) runBash(r *turnRun, d directives, produced *[]any) (bool, []string) {
	var calls []any
	s.emit(map[string]any{"type": "message_start", "message": s.assistant(nil, "pending", "")})
	for i, cmd := range d.bash {
		call := map[string]any{"type": "toolCall", "id": fmt.Sprintf("bash_%d", i+1), "name": "bash", "arguments": map[string]any{"command": cmd}}
		calls = append(calls, call)
		s.emit(s.update(map[string]any{"type": "toolcall_start", "contentIndex": i, "id": call["id"], "toolName": "bash"}))
		s.emit(s.update(map[string]any{"type": "toolcall_end", "contentIndex": i, "toolCall": call}))
	}
	m := s.assistant(calls, "toolUse", "")
	s.countAssistant(m)
	s.count(func(st *sessionStats) { st.toolCalls += len(calls) })
	s.emit(map[string]any{"type": "message_end", "message": m})
	s.persist(d, m)
	*produced = append(*produced, m)
	var results []any
	var outcomes []string
	aborted := false
	for i, cmd := range d.bash {
		callID := fmt.Sprintf("bash_%d", i+1)
		args := map[string]any{"command": cmd}
		s.emit(map[string]any{"type": "tool_execution_start", "toolCallId": callID, "toolName": "bash", "args": args})
		allowed, reason, ab := s.gateAsk(r, d, callID, args)
		out, isErr := "ran: "+cmd, false
		switch {
		case ab:
			aborted, out, isErr = true, "Operation aborted", true
		case !allowed:
			out, isErr = reason, true
		}
		result := map[string]any{"content": textContent(out), "details": map[string]any{}}
		s.emit(map[string]any{"type": "tool_execution_end", "toolCallId": callID, "toolName": "bash", "result": result, "isError": isErr, "durationMs": 1})
		tr := map[string]any{"role": "toolResult", "toolCallId": callID, "toolName": "bash", "content": textContent(out), "details": map[string]any{}, "isError": isErr, "timestamp": nowMs(), "durationMs": 1}
		s.count(func(st *sessionStats) { st.toolResults++ })
		s.emit(map[string]any{"type": "message_start", "message": tr})
		s.emit(map[string]any{"type": "message_end", "message": tr})
		s.persist(d, tr)
		*produced = append(*produced, tr)
		results = append(results, tr)
		if aborted {
			break
		}
		if allowed {
			outcomes = append(outcomes, "allowed "+cmd)
		} else {
			outcomes = append(outcomes, "blocked "+cmd+": "+reason)
		}
	}
	s.emit(map[string]any{"type": "turn_end", "message": m, "toolResults": results})
	if !aborted {
		s.emit(map[string]any{"type": "turn_start"})
	}
	return aborted, outcomes
}

// gateNotAllowed is what the gate tells the model when nobody approved a call (the dialog was cancelled).
const gateNotAllowed = "Not allowed: nobody approved this in Loop Now (the request was cancelled or the reply was stopped)."

// gateAsk is the permission gate's check of one bash call: allowed without the gate; otherwise what the person answered.
func (s *server) gateAsk(r *turnRun, d directives, callID string, args map[string]any) (allowed bool, reason string, aborted bool) {
	if s.gate == "" {
		return true, "", false
	}
	if d.review != "" {
		s.mu.Lock()
		provider, model := s.provider(), s.modelID()
		s.mu.Unlock()
		report, _ := json.Marshal(map[string]any{"review": map[string]any{"verdict": d.review, "provider": provider, "model": model,
			"usage": map[string]any{"input": 50, "output": 1, "cacheRead": 0, "cacheWrite": 0}, "durationMs": 7}})
		s.emit(map[string]any{"type": "extension_ui_request", "id": "status-" + shortID(), "method": "setStatus", "statusKey": s.gate, "statusText": string(report)})
		if d.review == "yes" {
			return true, "", false
		}
	}
	why := "mode"
	if d.review != "" {
		why = "review_" + d.review
	}
	placeholder := "not json"
	if !d.gateBad {
		b, _ := json.Marshal(map[string]any{"v": 1, "toolCallId": callID, "toolName": "bash", "input": args, "cwd": s.sess.cwd, "mode": s.gateMode, "why": why})
		placeholder = string(b)
	}
	s.emit(map[string]any{"type": "extension_ui_request", "id": "gate-" + shortID(), "method": "input", "title": s.gate, "placeholder": placeholder})
	select {
	case resp := <-s.uiResp:
		var a struct {
			Approved bool   `json:"approved"`
			Reason   string `json:"reason"`
		}
		value, _ := resp["value"].(string)
		if resp["cancelled"] == true || json.Unmarshal([]byte(value), &a) != nil {
			return false, gateNotAllowed, false
		}
		if a.Approved {
			return true, "", false
		}
		if a.Reason == "" {
			a.Reason = gateNotAllowed
		}
		return false, a.Reason, false
	case <-r.abortCh:
		return false, "", true
	}
}

// emitWarm outputs one cache warm usage entry (Pi 1.1.0 pushes session entries of type usage via entry_appended).
func (s *server) emitWarm(u usageSpec) {
	s.addUsage(u)
	s.emit(map[string]any{"type": "entry_appended", "entry": map[string]any{
		"type": "usage", "id": shortID(), "parentId": nil, "timestamp": isoNow(), "kind": "cache_warm",
		"provider": s.provider(), "model": s.modelID(), "usage": u.wire()}})
}

// countAssistant counts one finished assistant message and its usage.
func (s *server) countAssistant(m map[string]any) {
	s.count(func(st *sessionStats) { st.assistantMessages++ })
	if u, ok := m["usageSpec"].(usageSpec); ok {
		s.addUsage(u)
	}
	delete(m, "usageSpec")
}

// streamText streams the text in 3 chunks, once the turn is no longer held (see held); it returns the text output so
// far and whether it was aborted.
func (s *server) streamText(r *turnRun, text string, d directives, crash bool) (string, bool) {
	if r.held() {
		return "", true
	}
	chunks := split3(text)
	if crash && len(chunks) == 0 {
		fmt.Fprintln(os.Stderr, "fakepi: simulated crash")
		os.Exit(3)
	}
	var sent strings.Builder
	if len(chunks) > 0 {
		s.emit(s.update(map[string]any{"type": "text_start", "contentIndex": 0}))
	}
	for i, c := range chunks {
		if i > 0 && d.sleep > 0 && r.sleep(d.sleep) {
			return sent.String(), true
		}
		if r.aborted() {
			return sent.String(), true
		}
		s.emit(s.update(map[string]any{"type": "text_delta", "contentIndex": 0, "delta": c}))
		sent.WriteString(c)
		if crash && i == 0 {
			fmt.Fprintln(os.Stderr, "fakepi: simulated crash")
			os.Exit(3)
		}
	}
	if len(chunks) > 0 {
		s.emit(s.update(map[string]any{"type": "text_end", "contentIndex": 0, "content": text}))
	}
	return sent.String(), false
}

func (s *server) update(ev map[string]any) map[string]any {
	return map[string]any{"type": "message_update", "usage": zeroUsage(), "assistantMessageEvent": ev}
}

func (s *server) assistant(content []any, stop, errMsg string) map[string]any {
	m := map[string]any{
		"role":       "assistant",
		"content":    nonNil(content),
		"api":        "fakepi",
		"provider":   s.provider(),
		"model":      s.modelID(),
		"usage":      zeroUsage(),
		"stopReason": stop,
		"timestamp":  nowMs(),
	}
	if errMsg != "" {
		m["errorMessage"] = errMsg
	}
	if stop != "pending" {
		m["durationMs"] = 1
		s.mu.Lock()
		r := s.cur
		s.mu.Unlock()
		if r != nil && r.dir.usage != nil {
			m["usage"] = r.dir.usage.wire()
			m["usageSpec"] = *r.dir.usage // used only inside the process; deleted before output
		}
		if r != nil && r.dir.respModel != "" {
			m["responseModel"] = r.dir.respModel
		}
	}
	return m
}

// usageSpec is one usage report given in a directive.
type usageSpec struct {
	input, output, cacheRead, cacheWrite int64
	reasoning                            *int64
}

// wire outputs it in the shape of Pi 1.1.0's Usage (cost is always 0).
func (u usageSpec) wire() map[string]any {
	m := map[string]any{
		"input": u.input, "output": u.output, "cacheRead": u.cacheRead, "cacheWrite": u.cacheWrite,
		"totalTokens": u.input + u.output + u.cacheRead + u.cacheWrite,
		"cost":        map[string]any{"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "total": 0},
	}
	if u.reasoning != nil {
		m["reasoning"] = *u.reasoning
	}
	return m
}

// parseUsage parses "input,output[,cacheRead[,cacheWrite[,reasoning]]]".
func parseUsage(v string) *usageSpec {
	var n [5]int64
	parts := strings.Split(v, ",")
	for i := 0; i < len(parts) && i < 5; i++ {
		_, err := fmt.Sscanf(parts[i], "%d", &n[i])
		if err != nil {
			fmt.Fprintf(os.Stderr, "fakepi: invalid usage: %s\n", v)
			return nil
		}
	}
	u := &usageSpec{input: n[0], output: n[1], cacheRead: n[2], cacheWrite: n[3]}
	if len(parts) >= 5 {
		u.reasoning = &n[4]
	}
	return u
}

// ---- Directives ----

type toolSpec struct {
	name string
	fail bool
}

type directives struct {
	text         string
	hasText      bool
	tools        []toolSpec
	steps        []string // !step: say this in an assistant message of its own that runs one bash call, before the reply
	sleep        time.Duration
	errorMsg     string
	retry        bool
	crash        bool
	noAbort      bool
	rejectPrompt bool
	handled      bool
	noSession    bool
	usage        *usageSpec // usage carried by each finished assistant message
	context      bool       // !context: that usage is the session's context as input (see session.context)
	respModel    string
	toolUsage    *usageSpec
	compact      *usageSpec
	warm         *usageSpec
	warmAfter    *usageSpec
	ask          string   // !ask: send an extension dialog (confirm, select, input) before replying and wait for the answer
	bash         []string // !bash: bash tool calls, each checked by the permission gate when it is loaded
	review       string   // !review: the gate's model review says this about each !bash call (yes runs it unasked)
	gateBad      bool     // !gatebad: the gate's dialog carries a request that cannot be read
	showModel    bool     // !model: reply with the model and thinking level this turn runs with
	showCwd      bool     // !cwd: reply with the folder the session works in
	showVersion  bool     // !version: reply with the version this process plays
	found        bool     // whether any directive appeared
	rest         []string // non-directive words
}

func parseDirectives(msg string) directives {
	var d directives
	// The directives are read from the message itself, not from the saved conversation a handoff block carries
	// before it (earlier messages may hold directives meant for their own turn).
	if before, after, ok := strings.Cut(msg, "</conversation-handoff>"); ok && strings.Contains(before, "<conversation-handoff>") {
		msg = after
	}
	for _, tok := range strings.Fields(msg) {
		key, val, hasVal := strings.Cut(tok, "=")
		known := true
		switch {
		case key == "!text" && hasVal:
			d.text, d.hasText = underscores(val), true
		case key == "!tool" && hasVal:
			d.tools = append(d.tools, toolSpec{name: val})
		case key == "!step" && hasVal:
			d.steps = append(d.steps, underscores(val))
		case key == "!toolfail" && hasVal:
			d.tools = append(d.tools, toolSpec{name: val, fail: true})
		case key == "!sleep" && hasVal:
			dur, err := time.ParseDuration(val)
			if err != nil {
				fmt.Fprintf(os.Stderr, "fakepi: invalid !sleep: %s\n", val)
			}
			d.sleep = dur
		case key == "!error" && hasVal:
			d.errorMsg = underscores(val)
		case tok == "!retry":
			d.retry = true
		case tok == "!crash":
			d.crash = true
		case tok == "!noabort":
			d.noAbort = true
		case tok == "!rejectprompt":
			d.rejectPrompt = true
		case tok == "!handled":
			d.handled = true
		case tok == "!nosession":
			d.noSession = true
		case tok == "!model":
			d.showModel = true
		case tok == "!cwd":
			d.showCwd = true
		case tok == "!version":
			d.showVersion = true
		case key == "!ask" && hasVal:
			d.ask = val
		case key == "!bash" && hasVal:
			d.bash = append(d.bash, underscores(val))
		case key == "!review" && hasVal:
			d.review = val
		case tok == "!gatebad":
			d.gateBad = true
		case key == "!usage" && hasVal:
			d.usage = parseUsage(val)
		case key == "!context" && !hasVal:
			d.context = true
		case key == "!respmodel" && hasVal:
			d.respModel = val
		case key == "!toolusage" && hasVal:
			d.toolUsage = parseUsage(val)
		case key == "!compact" && hasVal:
			d.compact = parseUsage(val)
		case key == "!warm" && hasVal:
			d.warm = parseUsage(val)
		case key == "!warmafter" && hasVal:
			d.warmAfter = parseUsage(val)
		default:
			known = false
		}
		if known {
			d.found = true
		} else {
			d.rest = append(d.rest, tok)
		}
	}
	return d
}

// reply returns this turn's reply text: !text wins; otherwise the message is echoed (with directive words removed when
// there are directives). When echoing in neutral mode, it removes the run ID line the platform adds ("Run ID for this
// turn: ...", in old sessions “本轮运行ID：…” ("Run ID for this turn: ...")) and the directive words, keeps newlines,
// and uses the prefix "Got it: "; when nothing is left it replies "Got it.".
func (d directives) reply(msg string) string {
	if d.hasText {
		return d.text
	}
	if neutral {
		var lines []string
		for _, line := range strings.Split(msg, "\n") {
			// The run ID line the platform adds: English now, Chinese in old sessions; remove both.
			if strings.HasPrefix(line, "Run ID for this turn: ") || strings.HasPrefix(line, "本轮运行ID：") { // check-english: zh (older sessions start with this line)
				continue
			}
			var words []string
			for _, w := range strings.Fields(line) {
				if !parseDirectives(w).found {
					words = append(words, w)
				}
			}
			if len(words) > 0 {
				lines = append(lines, strings.Join(words, " "))
			}
		}
		if len(lines) == 0 {
			return "Got it."
		}
		return "Got it: " + strings.Join(lines, "\n")
	}
	if !d.found {
		return "echo: " + msg
	}
	return "echo: " + strings.Join(d.rest, " ")
}

func underscores(s string) string { return strings.ReplaceAll(s, "_", " ") }

// split3 splits the text by characters into at most 3 parts of as equal length as possible.
func split3(s string) []string {
	rs := []rune(s)
	if len(rs) == 0 {
		return nil
	}
	size := (len(rs) + 2) / 3
	var out []string
	for i := 0; i < len(rs); i += size {
		out = append(out, string(rs[i:min(i+size, len(rs))]))
	}
	return out
}

// ---- Helpers ----

func textContent(s string) []any {
	if s == "" {
		return []any{}
	}
	return []any{map[string]any{"type": "text", "text": s}}
}

func nonNil(v []any) []any {
	if v == nil {
		return []any{}
	}
	return v
}

func zeroUsage() map[string]any {
	return map[string]any{
		"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "totalTokens": 0,
		"cost": map[string]any{"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "total": 0},
	}
}

func nowMs() int64 { return time.Now().UnixMilli() }

func isoNow() string { return time.Now().UTC().Format("2006-01-02T15:04:05.000Z") }

func newUUIDv7() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	var ms [8]byte
	binary.BigEndian.PutUint64(ms[:], uint64(time.Now().UnixMilli()))
	copy(b[0:6], ms[2:8])
	b[6] = 0x70 | (b[6] & 0x0f)
	b[8] = 0x80 | (b[8] & 0x3f)
	h := hex.EncodeToString(b[:])
	return h[0:8] + "-" + h[8:12] + "-" + h[12:16] + "-" + h[16:20] + "-" + h[20:32]
}

func shortID() string {
	var b [4]byte
	_, _ = rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

// commands is the result of get_commands: one extension command per -e extension file (named after the file name
// without its extension), and one skill:<directory name> per --skill directory.
func (s *server) commands() []map[string]any {
	out := []map[string]any{}
	for _, e := range s.opts.extensions {
		if strings.HasPrefix(e, "builtin:") {
			continue
		}
		base := filepath.Base(e)
		out = append(out, map[string]any{"name": strings.TrimSuffix(base, filepath.Ext(base)), "description": "fakepi command from " + base,
			"source": "extension", "sourceInfo": map[string]any{"path": e, "source": "cli", "scope": "temporary", "origin": "top-level"}})
	}
	for _, sk := range s.opts.skills {
		out = append(out, map[string]any{"name": "skill:" + filepath.Base(sk), "source": "skill",
			"sourceInfo": map[string]any{"path": sk, "source": "cli", "scope": "temporary", "origin": "top-level"}})
	}
	return out
}

// extensionCommand works as in Pi: when the first character is / and the command name is an extension command, the
// extension handles it and it is not passed to the model.
func (s *server) extensionCommand(msg string) bool {
	name, ok := strings.CutPrefix(msg, "/")
	if !ok {
		return false
	}
	name, _, _ = strings.Cut(name, " ")
	for _, c := range s.commands() {
		if c["source"] == "extension" && c["name"] == name {
			return true
		}
	}
	return false
}
