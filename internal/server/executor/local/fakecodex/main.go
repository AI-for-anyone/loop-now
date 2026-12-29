// Command fakecodex is a fake Codex CLI for tests: it answers --version and login status, and `app-server` speaks the
// subset of the app-server protocol the platform uses (JSON-RPC over stdio, one JSON per line), without network access
// and without reading any credentials. Like the real one, a thread is saved (under $CODEX_HOME/fake-threads) only
// once it has had a turn; resuming, archiving or listing a thread that was never saved fails with "no rollout found".
// The granular approval policy is refused. thread/backgroundTerminals/terminate needs the experimental API asked for at
// initialize (as the real one does): it ends a command still running in the background (by its processId).
//
// The text of each message decides the reply (the first "fake:" word in it):
//
//	fake:history        reply history=<number of earlier turns in this thread> (forked threads count their copy)
//	fake:env            reply with the environment variables the platform cares about (JSON)
//	fake:config         reply with the thread and turn settings it received (JSON)
//	fake:speed          reply sent=<the turn's serviceTier: (nothing), null or its value> speed=<the thread's in effect>
//	fake:images         reply images=<number of images>
//	fake:tool <cmd>     run one command item, then reply ran
//	fake:toolfail       run one command item that fails, then reply ran
//	fake:files          a file change of two files and a web search whose query comes with its end, then reply files
//	fake:approval       ask the client to approve a command, then reply approval=<decision>
//	fake:patchapproval  as codex 0.167 does: start a file change item (an update and a new file), ask the client to
//	                    approve it by its item id alone, end the item declined or completed, then reply
//	                    approval=<decision>
//	fake:ask            ask the client a question, then reply answers=<JSON>
//	fake:sleep <dur>    wait for the duration (the word after it), or until interrupted, then reply slept
//	fake:slow           stream a dot every 50ms until interrupted
//	fake:noack          the same, but ignore turn/interrupt
//	fake:error <kind>   end the turn failed, with codexErrorInfo <kind>
//	fake:retry          report an error that will be retried, then reply ok
//	fake:autocompact    compact the thread's context by itself in the middle of the turn, as Codex does near the
//	                    window's end: a contextCompaction item (started, completed) and the older thread/compacted
//	                    notification the protocol still lists, then reply compacted
//	fake:usage          report token usage and rate limits, then reply usage
//	fake:context        reply context=<tokens>, then the call's usage with the thread's context as its input (as the
//	                    saved thread has it: 10000 tokens for each turn, thread/compact/start leaving 1000 for all before
//	                    it)
//	fake:calls          two model calls as codex 0.172 reports them: an empty reasoning item 40 ms after the turn started,
//	                    its first summary text 60 ms later, and a
//	                    command item, the call's usage (thread/tokenUsage/updated with its last breakdown and
//	                    modelContextWindow 258400), the command's end 60 ms later; then 40 ms on, an empty reply item,
//	                    60 ms on its text streamed over 80 ms and the second call's usage, then the usage of a call of
//	                    another thread; reply called
//	fake:partialusage   reply partial, then a call's usage with only inputTokens 999 and outputTokens 23 (no cached part)
//	fake:exit           stream a little text, then exit with code 3
//	fake:whole          send the reply as one completed item without deltas
//	fake:two            reply with two message items, first and second
//	fake:background <dur> <cmd>
//	                    start a command item (processId pty-<n>) and complete the turn while it runs; the item completes
//	                    after <dur> (exit code 0, its output in aggregatedOutput), with no turn of its own
//	fake:lose           the app-server forgets the commands running in the background without a word (no item/completed;
//	                    terminating one answers terminated false), then reply lost. FAKECODEX_TERMINATE_SILENT=1 leaves
//	                    thread/backgroundTerminals/terminate unanswered and the command running; =<command line> does so
//	                    only for that command.
//	fake:ownturn [dur]  reply ownturn next; once the turn has completed, give the thread an active goal "own" and start
//	                    a turn of its own for it that streams a dot every 50ms until interrupted, and for dur more
//	                    (300ms when not given) after that before it completes
//	fake:ownturns       reply interrupted=<number of such turns of its own that were interrupted>
//	fake:version        reply version=<the version this process plays>
//	anything else       reply echo: <text>
//
// As Codex 0.172 does, a turn/start while a turn runs adds nothing of its own: it answers with the running turn (Codex
// steers the message into it), and the message gets no reply of its own.
//
// review/start reviews as Codex 0.172 does: it answers with the review's turn, then runs an inner turn of another id
// (rootTurnId the review's) that turn/interrupt must name; it runs one command item, starts the reviewer's own message
// without ever completing it, and ends with exitedReviewMode and a whole message: review <target as JSON>
// model=<m> effort=<e> (the thread's settings). Instructions containing fake:slow wait until interrupted instead, and
// those containing fake:speed give review speed=<the thread's service tier>.
//
// Goals (thread/goal/get, set, clear) are kept per thread, as Codex 0.172 does; with $CODEX_HOME/.fakecodex-goals-off
// they fail as with goals turned off. A goal set active starts a turn of the server's own, and another after each one
// that leaves it active. Each goal turn runs one command item and replies goal turn <n> of <objective> (model=<m>
// effort=<e>), on the thread's settings. The objective decides: fake:steps <n> completes the goal in its n-th turn,
// fake:slow streams dots until interrupted (the goal stays active, and no turn follows), fake:idle ends each turn
// without completing it and starts no other; any other objective completes in the first turn. The thread's settings
// are its thread/start model and what thread/settings/update (experimental API) gives; a turn's own overrides are not
// kept for them.
//
// Service tiers work as in Codex 0.179: a thread starts or is forked at the serviceTier given (fast is priority, null is
// default), without one at service_tier of $CODEX_HOME/config.toml, and continues without one at the tier it was saved
// with; the answer names it, null for a tier the model does not list. turn/start and thread/settings/update change it for
// the turns after too, and thread/settings/updated tells the change. config/read answers the settings as they are now,
// with a secret of another key beside them; it fails while $CODEX_HOME/.fakecodex-config-fail exists.
// FAKECODEX_NO_TIERS=1 plays an older Codex: no tiers in its models, answers and notifications.
//
// `exec` runs one turn on the message read from stdin (the last argument is -) and prints its events as JSON lines
// (--json), writing the last message to the file of --output-last-message. The first "fake:" word anywhere in the
// message decides: fake:args, fake:env and fake:stdin (the message as read) reply with those; fake:tool <cmd> starts a
// command item, waits 2 seconds, then replies ran; fake:error <msg> ends with turn.failed and exit code 1; fake:slow
// waits until it is killed; fake:empty replies nothing; anything else replies echo: <message>. Without --ephemeral it
// saves the session under $CODEX_HOME/sessions, as the real one does.
//
// Environment: FAKECODEX_VERSION changes the version (a release laid out by fakerelease plays its own instead);
// FAKECODEX_ARGS_FILE gets one line per start (JSON: arguments
// and environment); login status reports logged out when $CODEX_HOME/.fakecodex-logged-out exists, and answers
// something it does not recognize when $CODEX_HOME/.fakecodex-login-unclear exists;
// FAKECODEX_MODELS (JSON array) replaces the model list, and so does $CODEX_HOME/.fakecodex-models.json; when
// $CODEX_HOME/.fakecodex-revoked exists, model/list logs to stderr, as Codex 0.167.0 does, that refreshing the list
// online was rejected (401 token_revoked) and answers from its cache; when $CODEX_HOME/.fakecodex-models-fail exists,
// model/list answers an error; while $CODEX_HOME/.fakecodex-models-wait exists, it does not answer.
//
// Like Codex 0.172, every command but --version refuses to run when CODEX_HOME is set to a folder that does not exist.
package main

import (
	"bufio"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"loop-now/internal/testutil/fakerelease"
)

// released is the version of the release this process was started from, read once (see fakerelease.Version).
var released = fakerelease.Version()

func version() string {
	if released != "" {
		return released
	}
	if v := os.Getenv("FAKECODEX_VERSION"); v != "" {
		return v
	}
	return "0.167.0"
}

func main() {
	if f := os.Getenv("FAKECODEX_ARGS_FILE"); f != "" {
		env := map[string]string{}
		for _, k := range []string{"CODEX_HOME", "HOME", "OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_SANDBOX"} {
			if v, ok := os.LookupEnv(k); ok {
				env[k] = v
			}
		}
		b, _ := json.Marshal(map[string]any{"args": os.Args[1:], "env": env})
		if out, err := os.OpenFile(f, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600); err == nil {
			out.Write(append(b, '\n'))
			out.Close()
		}
	}
	args := os.Args[1:]
	if h := os.Getenv("CODEX_HOME"); h != "" && !(len(args) > 0 && args[0] == "--version") {
		if _, err := os.Stat(h); err != nil {
			fmt.Fprintf(os.Stderr, "Error loading configuration: CODEX_HOME points to %q, but that path does not exist\n", h)
			os.Exit(1)
		}
	}
	switch {
	case len(args) > 0 && args[0] == "--version":
		fmt.Println("codex-cli " + version())
	case len(args) > 1 && args[0] == "login" && args[1] == "status":
		if _, err := os.Stat(filepath.Join(codexHome(), ".fakecodex-logged-out")); err == nil {
			fmt.Fprintln(os.Stderr, "Not logged in")
			os.Exit(1)
		}
		if _, err := os.Stat(filepath.Join(codexHome(), ".fakecodex-login-unclear")); err == nil {
			fmt.Fprintln(os.Stderr, "Something went wrong")
			os.Exit(1)
		}
		fmt.Fprintln(os.Stderr, "Logged in using ChatGPT")
	case len(args) > 0 && args[0] == "app-server":
		serve()
	case len(args) > 0 && args[0] == "exec":
		execTurn(args[1:])
	default:
		fmt.Fprintln(os.Stderr, "fakecodex: unknown arguments", args)
		os.Exit(2)
	}
}

func codexHome() string {
	if h := os.Getenv("CODEX_HOME"); h != "" {
		return h
	}
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".codex")
}

func newID() string {
	b := make([]byte, 16)
	rand.Read(b)
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:])
}

type savedTurn struct {
	ID   string `json:"id"`
	Text string `json:"text"`
}

type thread struct {
	ID    string      `json:"id"`
	Cwd   string      `json:"cwd"`
	Turns []savedTurn `json:"turns"`
	// CompactedAt is how many turns the thread had when it was last compacted; nil when it never was.
	CompactedAt *int `json:"compactedAt,omitempty"`
	// Tier is the service tier in effect (default is Standard; empty: none was ever given).
	Tier                  string         `json:"tier,omitempty"`
	Model                 string         `json:"-"`
	DeveloperInstructions string         `json:"-"`
	Config                map[string]any `json:"-"`
	ApprovalPolicy        any            `json:"-"`
	Sandbox               any            `json:"-"`
	// SettingsModel and SettingsEffort are what the server's own turns and reviews run on.
	SettingsModel  string `json:"-"`
	SettingsEffort string `json:"-"`
	// Active is the turn in progress; Goal is the thread's goal; OwnInterrupted counts the interrupted turns of the
	// server's own that fake:ownturn starts.
	Active         string `json:"-"`
	Goal           *goal  `json:"-"`
	OwnInterrupted int    `json:"-"`
	// OwnEnd is how long a turn of the server's own goes on after it is interrupted.
	OwnEnd time.Duration `json:"-"`
}

type goal struct {
	Objective string
	Status    string
	Turns     int
}

func (g *goal) json(threadID string) map[string]any {
	return map[string]any{"threadId": threadID, "objective": g.Objective, "status": g.Status, "tokenBudget": nil,
		"tokensUsed": 100 * g.Turns, "timeUsedSeconds": g.Turns, "createdAt": 1, "updatedAt": 2}
}

// context is the context of the thread's next model call (fake:context): 10000 tokens for each turn, a compaction
// leaving 1000 for all before it.
func (t *thread) context() int {
	if t.CompactedAt == nil {
		return 10000 * len(t.Turns)
	}
	return 1000 + 10000*(len(t.Turns)-*t.CompactedAt)
}

func threadPath(id string) string { return filepath.Join(codexHome(), "fake-threads", id+".json") }

func (t *thread) save() {
	os.MkdirAll(filepath.Dir(threadPath(t.ID)), 0o700)
	b, _ := json.Marshal(t)
	os.WriteFile(threadPath(t.ID), b, 0o600)
}

func load(id string) (*thread, error) {
	b, err := os.ReadFile(threadPath(id))
	if err != nil {
		return nil, fmt.Errorf("no rollout found for thread id %s", id)
	}
	var t thread
	if err := json.Unmarshal(b, &t); err != nil {
		return nil, err
	}
	return &t, nil
}

type server struct {
	out     sync.Mutex
	mu      sync.Mutex
	threads map[string]*thread
	roots   []string
	nextReq int
	waiting map[string]chan json.RawMessage // id of a request to the client -> its result
	stops   map[string]chan struct{}        // running turn id -> closed on turn/interrupt
	// experimental: initialize asked for the experimental API; terminals are the commands running in the background,
	// by processId.
	experimental bool
	terminals    map[string]*terminal
	nextPty      int
}

type terminal struct {
	threadID, turnID string
	item             map[string]any
	timer            *time.Timer
}

func (s *server) write(v any) {
	b, _ := json.Marshal(v)
	s.out.Lock()
	os.Stdout.Write(append(b, '\n'))
	s.out.Unlock()
}

func (s *server) result(id json.RawMessage, v any) {
	s.write(map[string]any{"jsonrpc": "2.0", "id": id, "result": v})
}

func (s *server) fail(id json.RawMessage, code int, msg string) {
	s.write(map[string]any{"jsonrpc": "2.0", "id": id, "error": map[string]any{"code": code, "message": msg}})
}

func (s *server) notify(method string, params any) {
	s.write(map[string]any{"jsonrpc": "2.0", "method": method, "params": params})
}

// ask sends a request to the client and waits for its result.
func (s *server) ask(method string, params any) json.RawMessage {
	s.mu.Lock()
	s.nextReq++
	id := fmt.Sprintf("srv-%d", s.nextReq)
	ch := make(chan json.RawMessage, 1)
	s.waiting[id] = ch
	s.mu.Unlock()
	s.write(map[string]any{"jsonrpc": "2.0", "id": id, "method": method, "params": params})
	select {
	case r := <-ch:
		return r
	case <-time.After(10 * time.Second):
		return nil
	}
}

func serve() {
	s := &server{threads: map[string]*thread{}, waiting: map[string]chan json.RawMessage{}, stops: map[string]chan struct{}{}, terminals: map[string]*terminal{}}
	sc := bufio.NewScanner(os.Stdin)
	sc.Buffer(make([]byte, 64<<10), 64<<20)
	for sc.Scan() {
		var m struct {
			ID     json.RawMessage `json:"id"`
			Method string          `json:"method"`
			Params json.RawMessage `json:"params"`
			Result json.RawMessage `json:"result"`
			Error  json.RawMessage `json:"error"`
		}
		if json.Unmarshal(sc.Bytes(), &m) != nil {
			continue
		}
		if m.Method == "" {
			var id string
			json.Unmarshal(m.ID, &id)
			s.mu.Lock()
			ch := s.waiting[id]
			delete(s.waiting, id)
			s.mu.Unlock()
			if ch != nil {
				if m.Error != nil {
					ch <- json.RawMessage(`{"error":true}`)
				} else {
					ch <- m.Result
				}
			}
			continue
		}
		if m.ID == nil {
			continue // a notification (initialized)
		}
		s.request(m.ID, m.Method, m.Params)
	}
}

func (s *server) request(id json.RawMessage, method string, raw json.RawMessage) {
	var p map[string]any
	json.Unmarshal(raw, &p)
	str := func(k string) string { v, _ := p[k].(string); return v }
	switch method {
	case "initialize":
		if caps, ok := p["capabilities"].(map[string]any); ok && caps["experimentalApi"] == true {
			s.mu.Lock()
			s.experimental = true
			s.mu.Unlock()
		}
		s.result(id, map[string]any{"userAgent": "fakecodex/" + version(), "codexHome": codexHome(), "platformFamily": "unix", "platformOs": "macos"})
	case "model/list":
		for {
			if _, err := os.Stat(filepath.Join(codexHome(), ".fakecodex-models-wait")); err != nil {
				break
			}
			time.Sleep(20 * time.Millisecond)
		}
		if _, err := os.Stat(filepath.Join(codexHome(), ".fakecodex-models-fail")); err == nil {
			s.fail(id, -32603, "failed to load models")
			return
		}
		models := modelList()
		if _, err := os.Stat(filepath.Join(codexHome(), ".fakecodex-revoked")); err == nil {
			fmt.Fprintln(os.Stderr, "\x1b[2m2026-11-24T05:27:39.181431Z\x1b[0m \x1b[31mERROR\x1b[0m \x1b[2mcodex_models_manager::manager\x1b[0m\x1b[2m:\x1b[0m failed to refresh available models: unexpected status 401 Unauthorized: Encountered invalidated oauth token for user, failing request, url: https://chatgpt.com/backend-api/codex/models?client_version=0.167.0, auth error: 401, auth error code: token_revoked")
		}
		s.result(id, map[string]any{"data": models, "nextCursor": nil})
	case "thread/start", "thread/resume", "thread/fork":
		if _, granular := p["approvalPolicy"].(map[string]any); granular {
			s.fail(id, -32600, "askForApproval.granular requires experimentalApi capability")
			return
		}
		var t *thread
		switch method {
		case "thread/start":
			t = &thread{ID: newID()}
		case "thread/resume":
			var err error
			if t, err = load(str("threadId")); err != nil {
				s.fail(id, -32600, err.Error())
				return
			}
		case "thread/fork":
			src, err := load(str("threadId"))
			if err != nil {
				s.fail(id, -32600, err.Error())
				return
			}
			t = &thread{ID: newID()}
			for _, turn := range src.Turns {
				t.Turns = append(t.Turns, turn)
				if turn.ID == str("lastTurnId") {
					break
				}
			}
			t.save()
		}
		t.Cwd, t.Model, t.DeveloperInstructions = str("cwd"), str("model"), str("developerInstructions")
		if v, given := p["serviceTier"]; given {
			t.Tier = tierValue(v)
		} else if method != "thread/resume" {
			t.Tier = tierValue(configTier())
		}
		t.Config, _ = p["config"].(map[string]any)
		t.ApprovalPolicy, t.Sandbox = p["approvalPolicy"], p["sandbox"]
		s.mu.Lock()
		s.threads[t.ID] = t
		s.mu.Unlock()
		opened := map[string]any{"thread": map[string]any{"id": t.ID, "turns": []any{}}, "model": t.Model}
		if !noTiers() {
			opened["serviceTier"] = nil
			if t.Tier == "default" || slices.Contains(modelTiers(t.Model), t.Tier) {
				opened["serviceTier"] = t.Tier
			}
		}
		s.result(id, opened)
	case "config/read":
		if _, err := os.Stat(filepath.Join(codexHome(), ".fakecodex-config-fail")); err == nil {
			s.fail(id, -32603, "failed to read the configuration")
			return
		}
		s.result(id, map[string]any{"config": map[string]any{"service_tier": configTier(),
			"mcp_servers": map[string]any{"private": map[string]any{"env": map[string]any{"TOKEN": "fake-config-secret"}}}}, "origins": map[string]any{}})
	case "thread/turns/list":
		t, err := load(str("threadId"))
		if err != nil {
			s.fail(id, -32600, err.Error())
			return
		}
		var data []any
		for i := len(t.Turns) - 1; i >= 0; i-- {
			data = append(data, map[string]any{"id": t.Turns[i].ID, "items": []any{}, "status": "completed"})
		}
		if limit, ok := p["limit"].(float64); ok && int(limit) < len(data) {
			data = data[:int(limit)]
		}
		s.result(id, map[string]any{"data": data, "nextCursor": nil})
	case "thread/archive":
		tid := str("threadId")
		if _, err := load(tid); err != nil {
			s.fail(id, -32600, err.Error())
			return
		}
		dst := filepath.Join(codexHome(), "fake-archived", tid+".json")
		os.MkdirAll(filepath.Dir(dst), 0o700)
		os.Rename(threadPath(tid), dst)
		s.result(id, map[string]any{})
	case "skills/extraRoots/set":
		s.mu.Lock()
		s.roots = nil
		for _, r := range p["extraRoots"].([]any) {
			s.roots = append(s.roots, r.(string))
		}
		s.mu.Unlock()
		s.result(id, map[string]any{})
	case "skills/list":
		// As codex 0.172 lists them: its own (scope system), the person's (user, one of them twice from two folders),
		// a plugin's, a disabled one, and each Skill folder under the extra roots.
		home := codexHome()
		skills := []any{
			map[string]any{"name": "imagegen", "description": "Generate images", "interface": map[string]any{"shortDescription": "Make images"},
				"path": filepath.Join(home, "skills", ".system", "imagegen", "SKILL.md"), "scope": "system", "enabled": true, "pluginId": nil},
			map[string]any{"name": "notes", "description": "Take notes", "path": filepath.Join(home, "skills", "notes", "SKILL.md"), "scope": "user", "enabled": true, "pluginId": nil},
			map[string]any{"name": "notes", "description": "Take notes again", "path": filepath.Join(home, "other", "notes", "SKILL.md"), "scope": "user", "enabled": true, "pluginId": nil},
			map[string]any{"name": "pdf:pdf", "description": "Read PDFs", "path": filepath.Join(home, "plugins", "pdf", "SKILL.md"), "scope": "user", "enabled": true, "pluginId": "pdf@openai"},
			map[string]any{"name": "off", "description": "Disabled", "path": filepath.Join(home, "skills", "off", "SKILL.md"), "scope": "user", "enabled": false, "pluginId": nil},
		}
		s.mu.Lock()
		roots := append([]string(nil), s.roots...)
		s.mu.Unlock()
		for _, root := range roots {
			entries, _ := os.ReadDir(root)
			for _, e := range entries {
				if _, err := os.Stat(filepath.Join(root, e.Name(), "SKILL.md")); err == nil {
					skills = append(skills, map[string]any{"name": e.Name(), "description": "An Agent skill", "path": filepath.Join(root, e.Name(), "SKILL.md"), "scope": "user", "enabled": true, "pluginId": nil})
				}
			}
		}
		var cwds []any
		if c, ok := p["cwds"].([]any); ok {
			cwds = c
		}
		var data []any
		for _, c := range cwds {
			data = append(data, map[string]any{"cwd": c, "skills": skills, "errors": []any{}})
		}
		s.result(id, map[string]any{"data": data})
	case "turn/start":
		s.mu.Lock()
		t := s.threads[str("threadId")]
		active := ""
		if t != nil {
			active = t.Active
		}
		s.mu.Unlock()
		if t == nil {
			s.fail(id, -32600, "thread not loaded: "+str("threadId"))
			return
		}
		if active != "" {
			s.result(id, map[string]any{"turn": map[string]any{"id": active, "items": []any{}, "status": "inProgress"}})
			return
		}
		turnID := newID()
		stop := make(chan struct{})
		s.mu.Lock()
		s.stops[turnID] = stop
		s.mu.Unlock()
		s.result(id, map[string]any{"turn": map[string]any{"id": turnID, "items": []any{}, "status": "inProgress"}})
		s.setTier(t, p, str("model"))
		go s.turn(t, turnID, p, stop)
	case "thread/compact/start":
		tid := str("threadId")
		// FAKECODEX_COMPACT=none ends the compaction turn without compacting, interrupted stops it as Codex would by
		// itself, before it compacts.
		if mode := os.Getenv("FAKECODEX_COMPACT"); mode == "none" || mode == "interrupted" {
			s.result(id, map[string]any{})
			turnID := newID()
			status := map[string]string{"none": "completed", "interrupted": "interrupted"}[mode]
			go func() {
				s.notify("turn/started", map[string]any{"threadId": tid, "turn": map[string]any{"id": turnID, "items": []any{}, "status": "inProgress"}})
				s.notify("turn/completed", map[string]any{"threadId": tid, "turn": map[string]any{"id": turnID, "items": []any{}, "status": status}})
			}()
			return
		}
		// The compaction is kept with the thread, as Codex keeps it in the rollout (a thread with no turn is not saved).
		s.mu.Lock()
		if t := s.threads[tid]; t != nil {
			at := len(t.Turns)
			t.CompactedAt = &at
			if at > 0 {
				t.save()
			}
		}
		s.mu.Unlock()
		s.result(id, map[string]any{})
		turnID := newID()
		go func() {
			s.notify("turn/started", map[string]any{"threadId": tid, "turn": map[string]any{"id": turnID, "items": []any{}, "status": "inProgress"}})
			item := map[string]any{"type": "contextCompaction", "id": newID()}
			s.notify("item/started", map[string]any{"threadId": tid, "turnId": turnID, "item": item, "startedAtMs": 0})
			s.notify("item/completed", map[string]any{"threadId": tid, "turnId": turnID, "item": item})
			s.notify("thread/compacted", map[string]any{"threadId": tid, "turnId": turnID})
			s.notify("turn/completed", map[string]any{"threadId": tid, "turn": map[string]any{"id": turnID, "items": []any{}, "status": "completed"}})
		}()
	case "thread/settings/update":
		s.mu.Lock()
		experimental := s.experimental
		t := s.threads[str("threadId")]
		if t != nil {
			if m := str("model"); m != "" {
				t.SettingsModel = m
			}
			if e := str("effort"); e != "" {
				t.SettingsEffort = e
			}
		}
		s.mu.Unlock()
		switch {
		case !experimental:
			s.fail(id, -32600, "thread/settings/update requires experimentalApi capability")
		case t == nil:
			s.fail(id, -32600, "thread not loaded: "+str("threadId"))
		default:
			s.result(id, map[string]any{})
			s.setTier(t, p, str("model"))
		}
	case "thread/goal/get", "thread/goal/set", "thread/goal/clear":
		s.goalRequest(id, method, p)
	case "review/start":
		s.mu.Lock()
		t := s.threads[str("threadId")]
		s.mu.Unlock()
		if t == nil {
			s.fail(id, -32600, "thread not loaded: "+str("threadId"))
			return
		}
		root, inner := newID(), newID()
		stop := make(chan struct{})
		s.mu.Lock()
		s.stops[inner] = stop
		s.mu.Unlock()
		s.result(id, map[string]any{"turn": map[string]any{"id": root, "rootTurnId": nil, "items": []any{}, "status": "inProgress"}, "reviewThreadId": t.ID})
		go s.review(t, root, inner, p["target"], stop)
	case "thread/backgroundTerminals/terminate":
		s.mu.Lock()
		experimental := s.experimental
		s.mu.Unlock()
		if !experimental {
			s.fail(id, -32600, "thread/backgroundTerminals/terminate requires experimentalApi capability")
			return
		}
		if s.terminateSilent(str("processId")) {
			return // no answer, and the command goes on
		}
		s.result(id, map[string]any{"terminated": s.endTerminal(str("processId"), true)})
	case "turn/interrupt":
		s.mu.Lock()
		stop := s.stops[str("turnId")]
		delete(s.stops, str("turnId"))
		active := ""
		if t := s.threads[str("threadId")]; t != nil {
			active = t.Active
		}
		s.mu.Unlock()
		if stop != nil {
			close(stop)
		} else if active != "" && active != str("turnId") {
			s.fail(id, -32600, "expected active turn id "+str("turnId")+" but found "+active)
			return
		}
		s.result(id, map[string]any{})
	default:
		s.fail(id, -32601, "fakecodex: unknown method "+method)
	}
}

// modelList is what model/list answers.
func modelList() []any {
	models := []any{
		map[string]any{"id": "gpt-test", "model": "gpt-test", "displayName": "GPT Test", "hidden": false, "isDefault": true, "defaultReasoningEffort": "medium",
			"inputModalities": []string{"text", "image"}, "supportedReasoningEfforts": efforts("low", "medium", "high", "xhigh", "ultra"), "defaultServiceTier": nil,
			"serviceTiers": tiers("priority", "Fast", "2x speed, increased usage", "ultrafast", "Ultrafast", "The fastest responses.", "warp", "Warp", "Unknown to the platform.")},
		map[string]any{"id": "gpt-mini", "model": "gpt-mini", "displayName": "GPT Mini", "hidden": false, "isDefault": false, "defaultReasoningEffort": "low",
			"inputModalities": []string{"text"}, "supportedReasoningEfforts": efforts("low", "medium"), "defaultServiceTier": nil,
			"serviceTiers": tiers("priority", "Fast", "1.5x speed")},
		map[string]any{"id": "gpt-hidden", "model": "gpt-hidden", "displayName": "Hidden", "hidden": true, "isDefault": false, "defaultReasoningEffort": "low",
			"inputModalities": []string{"text"}, "supportedReasoningEfforts": efforts("low"), "defaultServiceTier": nil, "serviceTiers": []any{}},
	}
	if custom := os.Getenv("FAKECODEX_MODELS"); custom != "" {
		models = nil
		json.Unmarshal([]byte(custom), &models)
	}
	if custom, err := os.ReadFile(filepath.Join(codexHome(), ".fakecodex-models.json")); err == nil {
		models = nil
		json.Unmarshal(custom, &models)
	}
	if noTiers() {
		for _, m := range models {
			delete(m.(map[string]any), "serviceTiers")
			delete(m.(map[string]any), "defaultServiceTier")
		}
	}
	return models
}

func noTiers() bool { return os.Getenv("FAKECODEX_NO_TIERS") == "1" }

// tiers are service tiers as model/list has them, from triples of id, name and description.
func tiers(words ...string) []any {
	out := []any{}
	for i := 0; i+2 < len(words); i += 3 {
		out = append(out, map[string]any{"id": words[i], "name": words[i+1], "description": words[i+2]})
	}
	return out
}

// modelTiers are the ids of the service tiers the model lists.
func modelTiers(model string) []string {
	var out []string
	for _, m := range modelList() {
		m := m.(map[string]any)
		if list, _ := m["serviceTiers"].([]any); m["id"] == model {
			for _, tier := range list {
				id, _ := tier.(map[string]any)["id"].(string)
				out = append(out, id)
			}
		}
	}
	return out
}

// configTier is service_tier of $CODEX_HOME/config.toml, read anew each time; nil when it is not set.
func configTier() any {
	b, _ := os.ReadFile(filepath.Join(codexHome(), "config.toml"))
	for line := range strings.Lines(string(b)) {
		if key, value, ok := strings.Cut(line, "="); ok && strings.TrimSpace(key) == "service_tier" {
			return strings.Trim(strings.TrimSpace(value), `"`)
		}
	}
	return nil
}

// tierValue is the tier a serviceTier stands for: null is default, fast is priority.
func tierValue(v any) string {
	switch tier, _ := v.(string); tier {
	case "":
		return "default"
	case "fast":
		return "priority"
	default:
		return tier
	}
}

// setTier gives the thread the serviceTier in p, if it has one, for this turn and the ones after; one the model does not
// list is default. thread/settings/updated tells a change.
func (s *server) setTier(t *thread, p map[string]any, model string) {
	v, given := p["serviceTier"]
	if model == "" {
		model = t.Model
	}
	s.mu.Lock()
	before := t.Tier
	if given {
		t.Tier = tierValue(v)
	}
	if !slices.Contains(modelTiers(model), t.Tier) {
		t.Tier = "default"
	}
	now := t.Tier
	s.mu.Unlock()
	if now != before && !noTiers() {
		s.notify("thread/settings/updated", map[string]any{"threadId": t.ID, "threadSettings": map[string]any{"model": model, "serviceTier": now}})
	}
}

func efforts(levels ...string) []any {
	var out []any
	for _, l := range levels {
		out = append(out, map[string]any{"reasoningEffort": l, "description": l})
	}
	return out
}

func (s *server) turn(t *thread, turnID string, p map[string]any, stop chan struct{}) {
	tid := t.ID
	text, images := "", 0
	var skills []string
	for _, in := range p["input"].([]any) {
		m := in.(map[string]any)
		switch m["type"] {
		case "text":
			text += m["text"].(string)
		case "image":
			images++
		case "skill":
			skills = append(skills, m["name"].(string)+"@"+m["path"].(string))
		}
	}
	if len(skills) > 0 {
		text += " [skills " + strings.Join(skills, ",") + "]"
	}
	prior := len(t.Turns)
	t.Turns = append(t.Turns, savedTurn{ID: turnID, Text: text})
	t.save()
	s.setActive(t, turnID)
	s.notify("turn/started", map[string]any{"threadId": tid, "turn": map[string]any{"id": turnID, "items": []any{}, "status": "inProgress"}})
	var after func()
	done := func(status string, turnErr any) {
		s.setActive(t, "")
		s.notify("turn/completed", map[string]any{"threadId": tid, "turn": map[string]any{"id": turnID, "items": []any{}, "status": status, "error": turnErr}})
		if after != nil {
			after()
		}
	}
	reply := func(text string) {
		item := newID()
		s.notify("item/started", map[string]any{"threadId": tid, "turnId": turnID, "item": map[string]any{"type": "agentMessage", "id": item, "text": ""}, "startedAtMs": 0})
		half := len(text) / 2
		for _, part := range []string{text[:half], text[half:]} {
			if part != "" {
				s.notify("item/agentMessage/delta", map[string]any{"threadId": tid, "turnId": turnID, "itemId": item, "delta": part})
			}
		}
		s.notify("item/completed", map[string]any{"threadId": tid, "turnId": turnID, "item": map[string]any{"type": "agentMessage", "id": item, "text": text}})
	}
	cmd, arg := "", ""
	if i := strings.Index(text, "fake:"); i >= 0 {
		word := strings.Fields(text[i:])
		cmd = word[0]
		if len(word) > 1 {
			arg = strings.Join(word[1:], " ")
		}
	}
	switch cmd {
	case "fake:history":
		reply(fmt.Sprintf("history=%d", prior))
	case "fake:version":
		reply("version=" + version())
	case "fake:env":
		env := map[string]string{}
		for _, k := range []string{"CODEX_HOME", "HOME", "OPENAI_API_KEY", "OPENAI_BASE_URL", "CODEX_API_KEY", "CODEX_SANDBOX"} {
			if v, ok := os.LookupEnv(k); ok {
				env[k] = v
			}
		}
		b, _ := json.Marshal(env)
		reply(string(b))
	case "fake:config":
		s.mu.Lock()
		roots := append([]string(nil), s.roots...)
		s.mu.Unlock()
		b, _ := json.Marshal(map[string]any{"cwd": t.Cwd, "model": p["model"], "effort": p["effort"], "threadModel": t.Model, "developerInstructions": t.DeveloperInstructions,
			"config": t.Config, "approvalPolicy": t.ApprovalPolicy, "sandbox": t.Sandbox, "extraRoots": roots})
		reply(string(b))
	case "fake:speed":
		sent := "(nothing)"
		if v, given := p["serviceTier"]; given {
			sent = "null"
			if tier, ok := v.(string); ok {
				sent = tier
			}
		}
		reply("sent=" + sent + " speed=" + s.speed(t))
	case "fake:images":
		reply(fmt.Sprintf("images=%d", images))
	case "fake:tool", "fake:toolfail":
		item := map[string]any{"type": "commandExecution", "id": newID(), "command": arg, "status": "inProgress"}
		s.notify("item/started", map[string]any{"threadId": tid, "turnId": turnID, "item": item, "startedAtMs": 0})
		item["status"], item["exitCode"] = "completed", 0
		if cmd == "fake:toolfail" {
			item["status"], item["exitCode"] = "failed", 1
		}
		s.notify("item/completed", map[string]any{"threadId": tid, "turnId": turnID, "item": item})
		reply("ran")
	case "fake:files":
		// A file change knows its files when it starts; a web search's query comes only with its end.
		patch := map[string]any{"type": "fileChange", "id": newID(), "status": "inProgress", "changes": []any{
			map[string]any{"path": "/w/a.go", "kind": map[string]any{"type": "update"}, "diff": "PRIVATE"},
			map[string]any{"path": "/w/b.go", "kind": map[string]any{"type": "add"}, "diff": "PRIVATE"}}}
		s.notify("item/started", map[string]any{"threadId": tid, "turnId": turnID, "item": patch, "startedAtMs": 0})
		patch["status"] = "completed"
		s.notify("item/completed", map[string]any{"threadId": tid, "turnId": turnID, "item": patch})
		search := map[string]any{"type": "webSearch", "id": newID(), "query": ""}
		s.notify("item/started", map[string]any{"threadId": tid, "turnId": turnID, "item": search, "startedAtMs": 0})
		search["query"], search["results"] = "go 1.27 release", []any{"PRIVATE"}
		s.notify("item/completed", map[string]any{"threadId": tid, "turnId": turnID, "item": search})
		reply("files")
	case "fake:approval":
		r := s.ask("item/commandExecution/requestApproval", map[string]any{"threadId": tid, "turnId": turnID, "itemId": newID(), "command": "rm -rf build"})
		var decision struct {
			Decision string `json:"decision"`
		}
		json.Unmarshal(r, &decision)
		reply("approval=" + decision.Decision)
	case "fake:patchapproval":
		patch := map[string]any{"type": "fileChange", "id": newID(), "status": "inProgress", "changes": []any{
			map[string]any{"path": "/w/index.html", "kind": map[string]any{"type": "update", "move_path": nil},
				"diff": "@@ -2,3 +2,3 @@\n <body>\n-<p><b>old</b> text</p>\n+<p><b>new</b> text</p>\n </body>\n"},
			map[string]any{"path": "/w/page.html", "kind": map[string]any{"type": "add"}, "diff": "<p class=\"x\">Tom & Jerry</p>\n"}}}
		s.notify("item/started", map[string]any{"threadId": tid, "turnId": turnID, "item": patch, "startedAtMs": 0})
		r := s.ask("item/fileChange/requestApproval", map[string]any{"threadId": tid, "turnId": turnID, "itemId": patch["id"],
			"startedAtMs": 0, "reason": nil, "grantRoot": nil})
		var decision struct {
			Decision string `json:"decision"`
		}
		json.Unmarshal(r, &decision)
		patch["status"] = "completed"
		if decision.Decision != "accept" {
			patch["status"] = "declined"
		}
		s.notify("item/completed", map[string]any{"threadId": tid, "turnId": turnID, "item": patch})
		reply("approval=" + decision.Decision)
	case "fake:ask":
		r := s.ask("item/tool/requestUserInput", map[string]any{"threadId": tid, "turnId": turnID, "itemId": newID(), "questions": []any{}})
		reply("answers=" + string(r))
	case "fake:sleep":
		var d time.Duration
		if f := strings.Fields(arg); len(f) > 0 {
			d, _ = time.ParseDuration(f[0])
		}
		select {
		case <-stop:
			done("interrupted", nil)
			return
		case <-time.After(d):
		}
		reply("slept")
	case "fake:slow", "fake:noack":
		item := newID()
		deadline := time.After(30 * time.Second)
		tick := time.NewTicker(50 * time.Millisecond)
		defer tick.Stop()
		for {
			select {
			case <-stop:
				if cmd == "fake:slow" {
					done("interrupted", nil)
					return
				}
				stop = nil
			case <-tick.C:
				s.notify("item/agentMessage/delta", map[string]any{"threadId": tid, "turnId": turnID, "itemId": item, "delta": "."})
			case <-deadline:
				done("completed", nil)
				return
			}
		}
	case "fake:error":
		turnErr := map[string]any{"message": "boom: " + arg, "codexErrorInfo": arg}
		s.notify("error", map[string]any{"threadId": tid, "turnId": turnID, "willRetry": false, "error": turnErr})
		done("failed", turnErr)
		return
	case "fake:autocompact":
		item := map[string]any{"type": "contextCompaction", "id": newID()}
		s.notify("item/started", map[string]any{"threadId": tid, "turnId": turnID, "item": item, "startedAtMs": 0})
		s.notify("item/completed", map[string]any{"threadId": tid, "turnId": turnID, "item": item})
		s.notify("thread/compacted", map[string]any{"threadId": tid, "turnId": turnID})
		reply("compacted")
	case "fake:retry":
		s.notify("error", map[string]any{"threadId": tid, "turnId": turnID, "willRetry": true, "error": map[string]any{"message": "retrying", "codexErrorInfo": "serverOverloaded"}})
		reply("ok")
	case "fake:usage":
		s.notify("thread/tokenUsage/updated", map[string]any{"threadId": tid, "turnId": turnID, "tokenUsage": map[string]any{
			"last":  map[string]any{"inputTokens": 100, "cachedInputTokens": 40, "outputTokens": 20, "reasoningOutputTokens": 5, "totalTokens": 120},
			"total": map[string]any{"inputTokens": 100, "cachedInputTokens": 40, "outputTokens": 20, "reasoningOutputTokens": 5, "totalTokens": 120}}})
		s.notify("account/rateLimits/updated", map[string]any{"rateLimits": map[string]any{"primary": map[string]any{"usedPercent": 42}}})
		reply("usage")
	case "fake:calls":
		usage := func(input, cached, output int) {
			s.notify("thread/tokenUsage/updated", map[string]any{"threadId": tid, "turnId": turnID, "tokenUsage": map[string]any{
				"last":               map[string]any{"inputTokens": input, "cachedInputTokens": cached, "outputTokens": output, "reasoningOutputTokens": 0, "totalTokens": input + output},
				"total":              map[string]any{"inputTokens": input, "cachedInputTokens": cached, "outputTokens": output, "reasoningOutputTokens": 0, "totalTokens": input + output},
				"modelContextWindow": 258400}})
		}
		time.Sleep(40 * time.Millisecond)
		reasoning := newID()
		s.notify("item/started", map[string]any{"threadId": tid, "turnId": turnID, "item": map[string]any{"type": "reasoning", "id": reasoning, "summary": []any{}, "content": []any{}}})
		time.Sleep(60 * time.Millisecond) // an empty reasoning item is no output yet
		s.notify("item/reasoning/summaryTextDelta", map[string]any{"threadId": tid, "turnId": turnID, "itemId": reasoning, "delta": "thinking", "summaryIndex": 0})
		s.notify("item/completed", map[string]any{"threadId": tid, "turnId": turnID, "item": map[string]any{"type": "reasoning", "id": reasoning, "summary": []any{"thinking"}, "content": []any{}}})
		item := map[string]any{"type": "commandExecution", "id": newID(), "command": "true", "status": "inProgress"}
		s.notify("item/started", map[string]any{"threadId": tid, "turnId": turnID, "item": item, "startedAtMs": 0})
		time.Sleep(80 * time.Millisecond)
		usage(5000, 4000, 60)
		time.Sleep(60 * time.Millisecond)
		item["status"], item["exitCode"] = "completed", 0
		s.notify("item/completed", map[string]any{"threadId": tid, "turnId": turnID, "item": item})
		time.Sleep(40 * time.Millisecond)
		msg := newID()
		s.notify("item/started", map[string]any{"threadId": tid, "turnId": turnID, "item": map[string]any{"type": "agentMessage", "id": msg, "text": ""}, "startedAtMs": 0})
		time.Sleep(60 * time.Millisecond) // an empty item is no output yet
		s.notify("item/agentMessage/delta", map[string]any{"threadId": tid, "turnId": turnID, "itemId": msg, "delta": "call"})
		time.Sleep(80 * time.Millisecond)
		s.notify("item/agentMessage/delta", map[string]any{"threadId": tid, "turnId": turnID, "itemId": msg, "delta": "ed"})
		s.notify("item/completed", map[string]any{"threadId": tid, "turnId": turnID, "item": map[string]any{"type": "agentMessage", "id": msg, "text": "called"}})
		usage(5200, 5000, 30)
		s.notify("thread/tokenUsage/updated", map[string]any{"threadId": "other-thread", "turnId": "other-turn", "tokenUsage": map[string]any{
			"last": map[string]any{"inputTokens": 98765, "cachedInputTokens": 2345, "outputTokens": 999}, "modelContextWindow": 200000}})
	case "fake:context":
		tokens := t.context()
		reply(fmt.Sprintf("context=%d", tokens))
		s.notify("thread/tokenUsage/updated", map[string]any{"threadId": tid, "turnId": turnID, "tokenUsage": map[string]any{
			"last":               map[string]any{"inputTokens": tokens, "cachedInputTokens": 0, "outputTokens": 5, "reasoningOutputTokens": 0, "totalTokens": tokens + 5},
			"total":              map[string]any{"inputTokens": tokens, "cachedInputTokens": 0, "outputTokens": 5, "reasoningOutputTokens": 0, "totalTokens": tokens + 5},
			"modelContextWindow": 258400}})
	case "fake:partialusage":
		reply("partial")
		s.notify("thread/tokenUsage/updated", map[string]any{"threadId": tid, "turnId": turnID, "tokenUsage": map[string]any{
			"last": map[string]any{"inputTokens": 999, "outputTokens": 23}}})
	case "fake:exit":
		s.notify("item/agentMessage/delta", map[string]any{"threadId": tid, "turnId": turnID, "itemId": newID(), "delta": "partial"})
		time.Sleep(50 * time.Millisecond)
		os.Exit(3)
	case "fake:whole":
		s.notify("item/completed", map[string]any{"threadId": tid, "turnId": turnID, "item": map[string]any{"type": "agentMessage", "id": newID(), "text": "whole"}})
	case "fake:two":
		reply("first")
		reply("second")
	case "fake:ownturn":
		reply("ownturn next")
		end, err := time.ParseDuration(arg)
		if err != nil {
			end = 300 * time.Millisecond
		}
		after = func() {
			s.mu.Lock()
			t.OwnEnd = end
			t.Goal = &goal{Objective: "own", Status: "active"}
			g := t.Goal.json(tid)
			s.mu.Unlock()
			s.notify("thread/goal/updated", map[string]any{"threadId": tid, "turnId": nil, "goal": g})
			go s.goalTurn(t, true)
		}
	case "fake:ownturns":
		s.mu.Lock()
		n := t.OwnInterrupted
		s.mu.Unlock()
		reply(fmt.Sprintf("interrupted=%d", n))
	case "fake:lose":
		s.mu.Lock()
		for pty, term := range s.terminals {
			term.timer.Stop()
			delete(s.terminals, pty)
		}
		s.mu.Unlock()
		reply("lost")
	case "fake:background":
		durText, command, _ := strings.Cut(arg, " ")
		dur, _ := time.ParseDuration(durText)
		s.mu.Lock()
		s.nextPty++
		pty := fmt.Sprintf("pty-%d", s.nextPty)
		item := map[string]any{"type": "commandExecution", "id": newID(), "command": command, "cwd": t.Cwd, "processId": pty, "status": "inProgress", "commandActions": []any{}}
		term := &terminal{threadID: tid, turnID: turnID, item: item}
		s.terminals[pty] = term
		s.mu.Unlock()
		s.notify("item/started", map[string]any{"threadId": tid, "turnId": turnID, "item": item, "startedAtMs": 0})
		term.timer = time.AfterFunc(dur, func() { s.endTerminal(pty, false) })
		reply("started")
	default:
		reply("echo: " + text)
	}
	done("completed", nil)
}

// execTurn answers one message as codex exec --json does.
func execTurn(args []string) {
	var outFile string
	ephemeral := false
	for i := 0; i < len(args); i++ {
		switch args[i] {
		case "--output-last-message", "-o":
			if i+1 < len(args) {
				outFile = args[i+1]
			}
		case "--ephemeral":
			ephemeral = true
		}
	}
	in, _ := io.ReadAll(os.Stdin)
	text := string(in)
	thread := newID()
	if !ephemeral {
		dir := filepath.Join(codexHome(), "sessions")
		_ = os.MkdirAll(dir, 0o700)
		_ = os.WriteFile(filepath.Join(dir, "rollout-"+thread+".jsonl"), in, 0o600)
	}
	event := func(v map[string]any) {
		b, _ := json.Marshal(v)
		fmt.Println(string(b))
	}
	event(map[string]any{"type": "thread.started", "thread_id": thread})
	event(map[string]any{"type": "turn.started"})
	cmd, arg := "", ""
	if i := strings.Index(text, "fake:"); i >= 0 {
		line, _, _ := strings.Cut(text[i:], "\n")
		cmd, arg, _ = strings.Cut(strings.TrimSpace(line), " ")
	}
	reply := func(r string) {
		event(map[string]any{"type": "item.completed", "item": map[string]any{"id": "item_1", "type": "agent_message", "text": r}})
		if outFile != "" {
			_ = os.WriteFile(outFile, []byte(r), 0o600)
		}
	}
	switch cmd {
	case "fake:args":
		b, _ := json.Marshal(os.Args[1:])
		reply(string(b))
	case "fake:env":
		env := map[string]string{}
		for _, k := range []string{"CODEX_HOME", "HOME", "OPENAI_API_KEY", "OPENAI_BASE_URL", "CODEX_API_KEY", "CODEX_SANDBOX"} {
			if v, ok := os.LookupEnv(k); ok {
				env[k] = v
			}
		}
		b, _ := json.Marshal(env)
		reply(string(b))
	case "fake:stdin":
		reply(text)
	case "fake:tool":
		event(map[string]any{"type": "item.started", "item": map[string]any{"id": "item_0", "type": "command_execution", "command": arg, "status": "in_progress"}})
		time.Sleep(2 * time.Second)
		event(map[string]any{"type": "item.completed", "item": map[string]any{"id": "item_0", "type": "command_execution", "command": arg, "exit_code": 0, "status": "completed"}})
		reply("ran")
	case "fake:error":
		event(map[string]any{"type": "turn.failed", "error": map[string]any{"message": arg}})
		os.Exit(1)
	case "fake:slow":
		time.Sleep(time.Hour)
	case "fake:empty":
	default:
		reply("echo: " + strings.TrimSpace(text))
	}
	event(map[string]any{"type": "turn.completed", "usage": map[string]any{"input_tokens": 10, "output_tokens": 5}})
}

// terminateSilent reports whether thread/backgroundTerminals/terminate of the command pty goes unanswered
// (FAKECODEX_TERMINATE_SILENT: 1 for every command, or the one command line).
func (s *server) terminateSilent(pty string) bool {
	silent := os.Getenv("FAKECODEX_TERMINATE_SILENT")
	if silent == "1" {
		return true
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	t := s.terminals[pty]
	return silent != "" && t != nil && t.item["command"] == silent
}

// endTerminal ends a command running in the background: it completes (its time is up) or is terminated; it reports
// whether one was running.
func (s *server) endTerminal(pty string, terminated bool) bool {
	s.mu.Lock()
	t := s.terminals[pty]
	delete(s.terminals, pty)
	s.mu.Unlock()
	if t == nil {
		return false
	}
	t.timer.Stop()
	item := map[string]any{}
	for k, v := range t.item {
		item[k] = v
	}
	item["status"], item["exitCode"], item["aggregatedOutput"] = "completed", 0, strings.Repeat("noise\n", 1000)+"finished\n"
	if terminated {
		item["status"], item["exitCode"], item["aggregatedOutput"] = "failed", -1, "terminated\n"
	}
	s.notify("item/completed", map[string]any{"threadId": t.threadID, "turnId": t.turnID, "item": item})
	return true
}

func (s *server) setActive(t *thread, turnID string) {
	s.mu.Lock()
	t.Active = turnID
	s.mu.Unlock()
}

// streamReply sends text as an agent message item in two deltas.
func (s *server) streamReply(tid, turnID, text string) {
	item := newID()
	s.notify("item/started", map[string]any{"threadId": tid, "turnId": turnID, "item": map[string]any{"type": "agentMessage", "id": item, "text": ""}, "startedAtMs": 0})
	half := len(text) / 2
	for _, part := range []string{text[:half], text[half:]} {
		if part != "" {
			s.notify("item/agentMessage/delta", map[string]any{"threadId": tid, "turnId": turnID, "itemId": item, "delta": part})
		}
	}
	s.notify("item/completed", map[string]any{"threadId": tid, "turnId": turnID, "item": map[string]any{"type": "agentMessage", "id": item, "text": text}})
}

// command runs one command item to its end.
func (s *server) command(tid, turnID, command string) {
	item := map[string]any{"type": "commandExecution", "id": newID(), "command": command, "status": "inProgress"}
	s.notify("item/started", map[string]any{"threadId": tid, "turnId": turnID, "item": item, "startedAtMs": 0})
	item["status"], item["exitCode"] = "completed", 0
	s.notify("item/completed", map[string]any{"threadId": tid, "turnId": turnID, "item": item})
}

// speed is the service tier the thread runs at.
func (s *server) speed(t *thread) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return t.Tier
}

// settings are the model and effort the server's own turns and reviews run on.
func (s *server) settings(t *thread) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	model := t.Model
	if t.SettingsModel != "" {
		model = t.SettingsModel
	}
	return "model=" + model + " effort=" + t.SettingsEffort
}

// slow streams a dot every 50ms until stop is closed (true) or the time is up (false): 30 seconds, or the duration
// given.
func (s *server) slow(tid, turnID string, stop chan struct{}, d ...time.Duration) bool {
	item := newID()
	limit := 30 * time.Second
	if len(d) > 0 {
		limit = d[0]
	}
	deadline := time.After(limit)
	tick := time.NewTicker(50 * time.Millisecond)
	defer tick.Stop()
	for {
		select {
		case <-stop:
			return true
		case <-tick.C:
			s.notify("item/agentMessage/delta", map[string]any{"threadId": tid, "turnId": turnID, "itemId": item, "delta": "."})
		case <-deadline:
			return false
		}
	}
}

func (s *server) review(t *thread, root, inner string, target any, stop chan struct{}) {
	tid := t.ID
	b, _ := json.Marshal(target)
	enter := map[string]any{"type": "enteredReviewMode", "id": newID(), "review": string(b)}
	s.notify("item/started", map[string]any{"threadId": tid, "turnId": root, "item": enter, "startedAtMs": 0})
	s.notify("item/completed", map[string]any{"threadId": tid, "turnId": root, "item": enter})
	s.mu.Lock()
	t.Turns = append(t.Turns, savedTurn{ID: root, Text: string(b)})
	s.mu.Unlock()
	t.save()
	s.setActive(t, inner)
	s.notify("turn/started", map[string]any{"threadId": tid, "turn": map[string]any{"id": inner, "rootTurnId": root, "items": []any{}, "status": "inProgress"}})
	s.command(tid, root, "git diff")
	s.notify("item/started", map[string]any{"threadId": tid, "turnId": root, "item": map[string]any{"type": "agentMessage", "id": newID(), "text": ""}, "startedAtMs": 0})
	end := func(status, text string) {
		msg := map[string]any{"type": "agentMessage", "id": newID(), "text": text}
		s.notify("item/started", map[string]any{"threadId": tid, "turnId": root, "item": msg, "startedAtMs": 0})
		s.notify("item/completed", map[string]any{"threadId": tid, "turnId": root, "item": msg})
		s.setActive(t, "")
		s.notify("turn/completed", map[string]any{"threadId": tid, "turn": map[string]any{"id": root, "rootTurnId": root, "items": []any{}, "status": status}})
	}
	if strings.Contains(string(b), "fake:slow") {
		select {
		case <-stop:
			end("interrupted", "Review was interrupted. Please re-run /review and wait for it to complete.")
		case <-time.After(30 * time.Second):
			end("completed", "slow review")
		}
		return
	}
	text := "review " + string(b) + " " + s.settings(t)
	if strings.Contains(string(b), "fake:speed") {
		text = "review speed=" + s.speed(t)
	}
	exit := map[string]any{"type": "exitedReviewMode", "id": newID(), "review": text}
	s.notify("item/started", map[string]any{"threadId": tid, "turnId": root, "item": exit, "startedAtMs": 0})
	s.notify("item/completed", map[string]any{"threadId": tid, "turnId": root, "item": exit})
	end("completed", text)
}

func (s *server) goalRequest(id json.RawMessage, method string, p map[string]any) {
	if _, err := os.Stat(filepath.Join(codexHome(), ".fakecodex-goals-off")); err == nil {
		s.fail(id, -32600, "goals feature is disabled")
		return
	}
	tid, _ := p["threadId"].(string)
	s.mu.Lock()
	t := s.threads[tid]
	s.mu.Unlock()
	if t == nil {
		s.fail(id, -32600, "thread not found: "+tid)
		return
	}
	switch method {
	case "thread/goal/get":
		s.mu.Lock()
		var g any
		if t.Goal != nil {
			g = t.Goal.json(tid)
		}
		s.mu.Unlock()
		s.result(id, map[string]any{"goal": g})
	case "thread/goal/clear":
		s.mu.Lock()
		cleared := t.Goal != nil
		t.Goal = nil
		s.mu.Unlock()
		s.result(id, map[string]any{"cleared": cleared})
		if cleared {
			s.notify("thread/goal/cleared", map[string]any{"threadId": tid})
		}
	case "thread/goal/set":
		objective, hasObjective := p["objective"].(string)
		status, _ := p["status"].(string)
		if len([]rune(objective)) > 4000 {
			s.fail(id, -32600, "goal objective must be at most 4000 characters")
			return
		}
		s.mu.Lock()
		if t.Goal == nil && !hasObjective {
			s.mu.Unlock()
			s.fail(id, -32600, "cannot update goal for thread "+tid+": no goal exists")
			return
		}
		if t.Goal == nil {
			t.Goal = &goal{}
		}
		if hasObjective {
			t.Goal.Objective = objective
			if status == "" {
				status = "active"
			}
		}
		if status != "" {
			t.Goal.Status = status
		}
		g := t.Goal.json(tid)
		start := t.Goal.Status == "active" && t.Active == ""
		s.mu.Unlock()
		s.result(id, map[string]any{"goal": g})
		s.notify("thread/goal/updated", map[string]any{"threadId": tid, "turnId": nil, "goal": g})
		if start {
			go s.goalTurn(t, false)
		}
	}
}

// goalTurn is a turn the server starts by itself for the thread's active goal; own marks fake:ownturn's, which streams
// until interrupted whatever the goal says.
func (s *server) goalTurn(t *thread, own bool) {
	tid, turnID := t.ID, newID()
	stop := make(chan struct{})
	s.mu.Lock()
	if t.Goal == nil || t.Goal.Status != "active" || t.Active != "" {
		s.mu.Unlock()
		return
	}
	t.Active = turnID
	s.stops[turnID] = stop
	t.Goal.Turns++
	n, objective := t.Goal.Turns, t.Goal.Objective
	t.Turns = append(t.Turns, savedTurn{ID: turnID, Text: "goal: " + objective})
	s.mu.Unlock()
	t.save()
	s.notify("turn/started", map[string]any{"threadId": tid, "turn": map[string]any{"id": turnID, "rootTurnId": turnID, "items": []any{}, "status": "inProgress"}})
	done := func(status string) {
		s.mu.Lock()
		delete(s.stops, turnID)
		t.Active = ""
		next := status == "completed" && t.Goal != nil && t.Goal.Status == "active" && !strings.Contains(objective, "fake:idle")
		s.mu.Unlock()
		s.notify("turn/completed", map[string]any{"threadId": tid, "turn": map[string]any{"id": turnID, "rootTurnId": turnID, "items": []any{}, "status": status}})
		if next {
			go s.goalTurn(t, false)
		}
	}
	if own || strings.Contains(objective, "fake:slow") {
		if s.slow(tid, turnID, stop) {
			if own {
				s.mu.Lock()
				end := t.OwnEnd
				s.mu.Unlock()
				s.slow(tid, turnID, nil, end)
				s.mu.Lock()
				t.OwnInterrupted++
				s.mu.Unlock()
			}
			done("interrupted")
			return
		}
		done("completed")
		return
	}
	s.command(tid, turnID, "make")
	s.streamReply(tid, turnID, fmt.Sprintf("goal turn %d of %s (%s)", n, objective, s.settings(t)))
	steps := 1
	if f := strings.Fields(objective); len(f) > 1 && f[0] == "fake:steps" {
		fmt.Sscan(f[1], &steps)
	}
	if !strings.Contains(objective, "fake:idle") && n >= steps {
		s.mu.Lock()
		var g map[string]any
		if t.Goal != nil {
			t.Goal.Status = "complete"
			g = t.Goal.json(tid)
		}
		s.mu.Unlock()
		if g != nil {
			s.notify("thread/goal/updated", map[string]any{"threadId": tid, "turnId": turnID, "goal": g})
		}
	}
	done("completed")
}
