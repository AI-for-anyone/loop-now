// Command fakeclaude is a fake Claude Code for tests: it speaks the same protocol as claude -p
// --input-format/--output-format stream-json, without network access and without reading any credentials. It also
// answers --version, auth status --json (including fields such as email, to check that the platform drops them) and
// purge.
//
// The text of each user message decides the reply (after the "Run ID for this turn: ..." line the platform starts a
// message with, so a fake turn can be sent through a running server):
//
//	fake:history       reply history=<number of earlier user messages in this session> (continued or forked sessions count too)
//	fake:env           reply with the environment variables the platform cares about (JSON)
//	fake:args          reply with the startup arguments (JSON)
//	fake:images        reply images=<number of images>
//	fake:tool <cmd>    call the Bash tool once, then reply ran
//	fake:tool2 <cmd>   same, but the tool call appears only in the full assistant message and its result is an error; reply ran2
//	fake:segments <a>|<b>|...
//	                   say each text in a model message of its own, with a Bash tool call (echo <n>) after each but the
//	                   last, as Claude Code does when it talks between commands; the result holds only the last text
//	                   (default one|two|three)
//	fake:slowsegments <dur> <a>|<b>|...
//	                   the same, waiting <dur> before each text after the first (so a reply can be seen while it streams)
//	fake:files         call Read, Edit, NotebookEdit, Grep, Glob and WebSearch once each (full assistant message), then reply files
//	fake:bigline       print one very long line, then print nothing more
//	fake:subagent      first print some sub-Agent text (non-empty parent_tool_use_id), then reply main
//	fake:error <msg>   end the turn with an error
//	fake:notloggedin   end with api_error, as when not logged in
//	fake:slow [<text>] print a dot every 50ms until interrupted (control message or SIGINT); with <text>, first say it
//	                   and call the Bash tool once
//	fake:noack         same, but do not answer the interrupt control message, so only SIGINT works
//	fake:exit [<text>] print a little text, then exit with exit code 3; with <text>, first say it and call the Bash tool
//	fake:ratelimit     print a rate_limit_event first, then reply
//	fake:version       reply version=<the version this process plays>
//	fake:usage2        result carries usage for two models
//	fake:calls         make three model calls of the session (each assistant message carries its usage, as claude 2.1.332
//	                   prints it: the first repeated for each of its two content blocks), with a sub-Agent's call and a
//	                   synthetic message between them, then reply summed; the result names the session's model with a
//	                   [1m] context marker
//	fake:streamcalls   make two model calls as the API stream gives them (claude --include-partial-messages): each
//	                   message_start carries the input and cache counts, message_delta the output count; the first
//	                   thinks (its thinking block starts empty, 60 ms before its first thinking) and calls Bash, whose
//	                   result comes 60 ms after it ended; the second replies streamed (its text block starts empty, 60 ms
//	                   before its first text); 40 ms pass before each call's first block and 80 ms of output; the result's
//	                   modelUsage gives the model's contextWindow (200000)
//	fake:background <dur> <cmd>
//	                   run <cmd> with the Bash tool in the background (as Claude Code 2.1.332 reports it: background_tasks_changed,
//	                   task_started, a tool result naming the task and its output file), reply started; <dur> after this
//	                   turn ended (so the task always outlives it, however slowly the turn is written) the task ends
//	                   (task_updated, task_notification, an empty background_tasks_changed) and, when no turn is going on,
//	                   Claude Code replies by itself: a turn of its own (init, text "background done", result with usage)
//	                   A <cmd> of then:<dur2> has that turn of its own start another background task for <dur2> and end
//	                   after it has ended; Claude Code then replies by itself once more about it, 0.5 s after that turn
//	                   (as claude 2.1.332 did with a watcher that failed at once).
//	fake:lose <id> [status]
//	                   the background task <id> ends without a word to the host (no task_updated, task_notification or
//	                   background_tasks_changed), then reply lost: with a status (completed, failed, killed) Claude Code
//	                   still knows it as ended that way, without one it has forgotten it
//	fake:autocompact   compact the context by itself in the middle of the turn, as Claude Code does near the window's
//	                   end: call Bash, then a compacting status, the boundary (trigger auto, the context before and
//	                   after) and the summary as a user message, then reply compacted
//	fake:context       make one model call (streamed) whose context is the session's, as the session record has it:
//	                   10000 tokens for each user message, a /compact leaving 1000 for all before it; reply
//	                   context=<tokens>
//	fake:wait <dur>    reply waited after <dur>
//	fake:model         reply model=<the model this turn runs on> effort=<the effort it runs with, empty for the default>
//	fake:ask <cmd>     ask the host to use the Bash tool on <cmd> (a can_use_tool control request, as with
//	                   --permission-prompt-tool stdio, in claude 2.1.332's shape), then reply allowed, or denied:
//	                   <message>; an interrupt while waiting cancels the request (control_cancel_request) and ends the
//	                   turn interrupted. Without --permission-prompt-tool stdio it replies sandbox-denied at once.
//	fake:askbrowser <url>  the same for Loop Now's browser tool opening <url> (mcp__loop-now-browser__tabs_create).
//	fake:askdrawing <tool> the same for Loop Now's drawing tool <tool> (mcp__loop-now-drawings__<tool>).
//	anything else      reply echo: <text>
//
// FAKECLAUDE_FOLLOWUP_NO_RESULT=1 leaves out the result of such a turn of its own.
//
// FAKECLAUDE_REPLY_DELAY=<dur> has fake:background reply <dur> after it started the task, as on a busy machine that
// writes the turn slowly.
//
// FAKECLAUDE_STALE_TASK=<id>[,<id>...] behaves as claude 2.1.332 does when it continues a session in which background
// tasks were still running: 0.3 s after start, before any message is handled, it reports each as stopped
// (task_notification) and then settles them in a turn of its own with no output (session_title_changed, init, result
// success with an empty result and num_turns 0); a message that came meanwhile is handled after it.
//
// The control request stop_task (request.task_id) stops a background task: it ends as stopped (killed), and Claude Code
// replies by itself as after any end. For a task that is not running it answers an error, as claude 2.1.337 words it:
// "Task <id> is not running (status: <status>)" for one it knows has ended, "No task found with ID: <id>. …" for one it
// does not know. FAKECLAUDE_STOP_SILENT=1 leaves stop_task unanswered and the task running; FAKECLAUDE_STOP_SILENT=<command>
// does so only for the task running that command. set_model (request.model) switches the model of the next turn and
// answers it, as claude 2.1.333 does ({"model": <full name>}); apply_flag_settings with settings.effortLevel switches the effort (null:
// the model's default). FAKECLAUDE_REFUSE_SWITCH=1 refuses both (subtype error, as claude does for an unknown model).
// Every other control request is answered with success.
//
// A .fakeclaude-models.json under HOME ({"models": [...], "sizes": {...}, "retired": {...}, "silent": ...}) makes it a
// claude that lists its models: the answer to initialize has models as given, with the version it plays
// (claude_code_version) and account (tokenSource none when logged out, as claude 2.1.356 says it, whose list then has the
// newest models only). apply_flag_settings with settings.model chooses the model get_context_usage tells the size of
// (rawMaxTokens: as sizes says, 1000000 for any other). get_settings tells the model that is really used
// (applied.model): a retired one is replaced by the one retired names, without a word, and so does set_model. "silent":
// "sizes" leaves get_context_usage unanswered; "initialize" leaves initialize unanswered. Without the file it is a
// claude too old to list models. FAKECLAUDE_CONTROL_LOG gets a line per control request (<pid> <subtype> <model>) and one
// at the end (<pid> exit).
//
// With --output-format json (print mode, one message read whole from stdin, one result printed) the first "fake:"
// word anywhere in the message decides: fake:args, fake:env and fake:stdin (the message as read) reply as above;
// fake:error <msg> ends with an error result and exit code 1; fake:slow waits until it is killed; fake:empty replies
// nothing; anything else replies echo: <message>. Without --no-session-persistence it writes a session record, as the
// real one does.
//
// Environment variables: FAKECLAUDE_VERSION changes the version (a release laid out by fakerelease plays its own
// instead); FAKECLAUDE_EXIT_AT_START=1 reports an unknown option
// and exits right at startup; FAKECLAUDE_NO_INIT=1 prints nothing even when a message arrives; FAKECLAUDE_LOGGED_IN=0,
// or a .fakeclaude-logged-out file under HOME, makes auth status report logged out; FAKECLAUDE_AUTH_FAIL=1 makes auth
// status fail; FAKECLAUDE_NO_TRANSCRIPT=1 writes no session record (simulating the platform not finding it);
// FAKECLAUDE_EXTRA_SKILLS (comma-separated) is added to the Skill list in init, simulating bundled Skills added by a
// new claude; FAKECLAUDE_ARGS_FILE gets one line of arguments (JSON) appended per start; purge calls are logged to
// FAKECLAUDE_LOG and to .fakeclaude-purge.log under HOME (one line each: purge <path> -y).
package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"loop-now/internal/server/claudecli"
	"loop-now/internal/testutil/fakerelease"
)

var (
	outMu sync.Mutex
	out   = bufio.NewWriter(os.Stdout)
	// turnMu is held while a turn is written: a reply Claude Code gives by itself waits for the turn in progress, and
	// the next message waits for such a reply.
	turnMu sync.Mutex
	// tasks are the background tasks running, by task id.
	tasksMu sync.Mutex
	tasks   = map[string]*bgTask{}
	nextBg  int
	// waiting are the tasks started in the turn for a message being written: their time runs once it has ended.
	waiting []*bgTask
	// endedTasks are the tasks that have ended and that Claude Code still knows, by task id: how they ended, as stop_task
	// answers it (completed, killed, or what fake:lose said).
	endedTasks = map[string]string{}
)

type bgTask struct {
	id, toolUse, command, outFile string
	dur                           time.Duration
	timer                         *time.Timer // nil until its time runs
	// own: it was started in a turn of Claude Code's own, and ends while that turn goes on.
	own bool
}

func emit(v any) {
	b, _ := json.Marshal(v)
	outMu.Lock()
	defer outMu.Unlock()
	out.Write(append(b, '\n'))
	out.Flush()
}

// released is the version of the release this process was started from, read once (see fakerelease.Version).
var released = fakerelease.Version()

func version() string {
	if released != "" {
		return released
	}
	if v := os.Getenv("FAKECLAUDE_VERSION"); v != "" {
		return v
	}
	return "9.9.9"
}

func main() {
	args := os.Args[1:]
	switch {
	case len(args) > 0 && (args[0] == "--version" || args[0] == "-v"):
		fmt.Println(version() + " (Claude Code)")
		return
	case len(args) >= 2 && args[0] == "auth" && args[1] == "status":
		authStatus()
		return
	case len(args) >= 1 && args[0] == "purge":
		purge(args[1:])
		return
	}
	if f := os.Getenv("FAKECLAUDE_ARGS_FILE"); f != "" {
		b, _ := json.Marshal(args)
		if fh, err := os.OpenFile(f, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600); err == nil {
			fh.Write(append(b, '\n'))
			fh.Close()
		}
	}
	if os.Getenv("FAKECLAUDE_EXIT_AT_START") == "1" {
		fmt.Fprintln(os.Stderr, "error: unknown option '--bogus-flag'")
		os.Exit(1)
	}
	for i := 0; i+1 < len(args); i++ {
		if args[i] == "--output-format" && args[i+1] == "json" {
			printMode(args)
			return
		}
	}
	run(args)
}

// printMode answers one message read whole from stdin with one JSON result, as claude -p --output-format json does.
func printMode(args []string) {
	in, _ := io.ReadAll(os.Stdin)
	text := string(in)
	if !slices.Contains(args, "--no-session-persistence") {
		s := &session{id: "fake-print-session"}
		s.path = transcript(s.id)
		s.record(text)
	}
	cmd, arg := "", ""
	if i := strings.Index(text, "fake:"); i >= 0 {
		line, _, _ := strings.Cut(text[i:], "\n")
		cmd, arg, _ = strings.Cut(strings.TrimSpace(line), " ")
	}
	result := func(isError bool, r string) {
		b, _ := json.Marshal(map[string]any{"type": "result", "subtype": "success", "is_error": isError, "duration_ms": 1, "num_turns": 1,
			"result": r, "session_id": "fake-print-session", "total_cost_usd": 0.001})
		fmt.Println(string(b))
	}
	switch cmd {
	case "fake:args":
		b, _ := json.Marshal(os.Args[1:])
		result(false, string(b))
	case "fake:env":
		result(false, envReport())
	case "fake:stdin":
		result(false, text)
	case "fake:error":
		result(true, arg)
		os.Exit(1)
	case "fake:slow":
		time.Sleep(time.Hour)
	case "fake:empty":
		result(false, "")
	default:
		result(false, "echo: "+strings.TrimSpace(text))
	}
}

func authStatus() {
	if os.Getenv("FAKECLAUDE_AUTH_FAIL") == "1" {
		fmt.Fprintln(os.Stderr, "auth status failed for private@example.com")
		os.Exit(2)
	}
	home, _ := os.UserHomeDir()
	// The platform runs auth status with a minimal environment, so tests control it with a marker file under HOME
	// instead.
	_, loggedOut := os.Stat(filepath.Join(home, ".fakeclaude-logged-out"))
	// Like the real claude: without USER it cannot find the local login.
	loggedIn := os.Getenv("FAKECLAUDE_LOGGED_IN") != "0" && loggedOut != nil && os.Getenv("USER") != ""
	method := "claude.ai"
	if !loggedIn {
		method = "none"
	}
	b, _ := json.Marshal(map[string]any{"loggedIn": loggedIn, "authMethod": method, "apiProvider": "firstParty", "subscriptionType": "max",
		"planTier": "max_20x", "loginExpiresAt": "2099-01-01T00:00:00Z", "email": "private@example.com", "orgId": "org-private-id", "orgName": "Private Org",
		"configDirectory": filepath.Join(home, ".claude"), "projectsDirectory": filepath.Join(home, ".claude", "projects"), "analyticsDisabled": false, "storedClaudeAiLogin": true})
	fmt.Println(string(b))
	if !loggedIn {
		os.Exit(1) // the real claude exits with 1 when not logged in, but still prints the JSON
	}
}

func purge(args []string) {
	home, _ := os.UserHomeDir()
	// The platform also runs purge with a minimal environment: besides FAKECLAUDE_LOG, it is also logged under HOME.
	for _, f := range []string{os.Getenv("FAKECLAUDE_LOG"), filepath.Join(home, ".fakeclaude-purge.log")} {
		if f == "" {
			continue
		}
		if fh, err := os.OpenFile(f, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600); err == nil {
			fmt.Fprintln(fh, "purge "+strings.Join(args, " "))
			fh.Close()
		}
	}
	fmt.Println("Purged 1 item(s).")
}

// flags are the startup arguments the fake claude cares about.
type flags struct {
	model, sessionID, resume string
	effort                   string
	fork                     bool
	// promptTool is --permission-prompt-tool: with stdio, permission prompts come to the host as can_use_tool control
	// requests; without it (as claude 2.1.332 does), a tool that needs approval is denied at once.
	promptTool string
	tools      []string
	mcp        []string
	skills     []string // Skills from --plugin-dir (<plugin name>:<Skill name>) and FAKECLAUDE_EXTRA_SKILLS
}

func parse(args []string) flags {
	var f flags
	for i := 0; i < len(args); i++ {
		next := func() string {
			if i+1 < len(args) {
				i++
				return args[i]
			}
			return ""
		}
		switch args[i] {
		case "--model":
			f.model = next()
		case "--effort":
			f.effort = next()
		case "--session-id":
			f.sessionID = next()
		case "--resume", "-r":
			f.resume = next()
		case "--permission-prompt-tool":
			f.promptTool = next()
		case "--fork-session":
			f.fork = true
		case "--plugin-dir":
			dir := next()
			var manifest struct {
				Name string `json:"name"`
			}
			if b, err := os.ReadFile(filepath.Join(dir, ".claude-plugin", "plugin.json")); err == nil && json.Unmarshal(b, &manifest) == nil {
				entries, _ := os.ReadDir(filepath.Join(dir, "skills"))
				for _, e := range entries {
					if e.IsDir() {
						f.skills = append(f.skills, manifest.Name+":"+e.Name())
					}
				}
			}
		case "--tools":
			for _, t := range strings.Split(next(), ",") {
				if t = strings.TrimSpace(t); t != "" {
					f.tools = append(f.tools, t)
				}
			}
		case "--mcp-config":
			var cfg struct {
				MCPServers map[string]any `json:"mcpServers"`
			}
			v := next()
			raw := []byte(v)
			if !strings.HasPrefix(strings.TrimSpace(v), "{") {
				raw, _ = os.ReadFile(v)
			}
			if json.Unmarshal(raw, &cfg) == nil {
				for name := range cfg.MCPServers {
					f.mcp = append(f.mcp, name)
				}
				sort.Strings(f.mcp)
			}
		}
	}
	for _, s := range strings.Split(os.Getenv("FAKECLAUDE_EXTRA_SKILLS"), ",") {
		if s = strings.TrimSpace(s); s != "" {
			f.skills = append(f.skills, s)
		}
	}
	return f
}

func projectsDir() string {
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".claude", "projects")
}

// transcript is the session record: it lives under ~/.claude/projects/<encoded working directory>, encoded with the
// same function the platform uses (the one applied after path resolution).
func transcript(id string) string {
	cwd, _ := os.Getwd()
	return filepath.Join(projectsDir(), claudecli.ProjectDirName(cwd), id+".jsonl")
}

// history reads the number of user messages already in the session to continue: when resume is a .jsonl path it reads
// that file, otherwise it looks up the session ID under projects.
func history(resume string) (int, []string) {
	path := resume
	if !strings.HasSuffix(resume, ".jsonl") {
		matches, _ := filepath.Glob(filepath.Join(projectsDir(), "*", resume+".jsonl"))
		if len(matches) == 0 {
			fmt.Fprintln(os.Stderr, "No conversation found with session ID: "+resume)
			os.Exit(1)
		}
		path = matches[0]
	}
	b, err := os.ReadFile(path)
	if err != nil {
		fmt.Fprintln(os.Stderr, "cannot read session: "+err.Error())
		os.Exit(1)
	}
	lines := strings.Split(strings.TrimSpace(string(b)), "\n")
	if len(lines) == 1 && lines[0] == "" {
		return 0, nil
	}
	return len(lines), lines
}

type session struct {
	id    string
	path  string
	count int
}

func (s *session) record(text string) {
	if os.Getenv("FAKECLAUDE_NO_TRANSCRIPT") == "1" {
		s.count++
		return
	}
	if err := os.MkdirAll(filepath.Dir(s.path), 0o700); err != nil {
		return
	}
	b, _ := json.Marshal(map[string]any{"type": "user", "sessionId": s.id, "text": text})
	if fh, err := os.OpenFile(s.path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600); err == nil {
		fh.Write(append(b, '\n'))
		fh.Close()
	}
	s.count++
}

// context is the context of the session's next model call (fake:context), from its record: 10000 tokens for each user
// message, a /compact leaving 1000 for all before it. Without a record it counts the messages of this process.
func (s *session) context() int {
	b, err := os.ReadFile(s.path)
	if err != nil {
		return 10000 * s.count
	}
	n, base := 0, 0
	for _, line := range strings.Split(strings.TrimSpace(string(b)), "\n") {
		var m struct {
			Text string `json:"text"`
		}
		if json.Unmarshal([]byte(line), &m) != nil {
			continue
		}
		if strings.HasPrefix(m.Text, "/compact") {
			n, base = 0, 1000
			continue
		}
		n++
	}
	return base + 10000*n
}

func openSession(f flags) *session {
	s := &session{id: f.sessionID}
	if f.resume != "" {
		n, lines := history(f.resume)
		if !f.fork && s.id == "" {
			s.id = strings.TrimSuffix(filepath.Base(f.resume), ".jsonl")
		}
		if s.id == "" {
			s.id = "forked-session"
		}
		s.path = transcript(s.id)
		s.count = n
		if f.fork {
			_ = os.MkdirAll(filepath.Dir(s.path), 0o700)
			_ = os.WriteFile(s.path, []byte(strings.Join(lines, "\n")+"\n"), 0o600)
		}
		return s
	}
	if s.id == "" {
		s.id = "fake-session"
	}
	s.path = transcript(s.id)
	return s
}

// inbound is one line on stdin.
type inbound struct {
	Type      string `json:"type"`
	RequestID string `json:"request_id"`
	Request   struct {
		Subtype  string         `json:"subtype"`
		TaskID   string         `json:"task_id"`
		Model    string         `json:"model"`
		Settings map[string]any `json:"settings"`
	} `json:"request"`
	Response struct {
		RequestID string `json:"request_id"`
		Response  struct {
			Behavior string `json:"behavior"`
			Message  string `json:"message"`
		} `json:"response"`
	} `json:"response"`
	Message struct {
		Content json.RawMessage `json:"content"`
	} `json:"message"`
}

// listing is .fakeclaude-models.json under HOME.
var listing struct {
	Models  []map[string]any
	Sizes   map[string]int
	Retired map[string]string
	Silent  string
}

func readListing() {
	home, _ := os.UserHomeDir()
	if b, err := os.ReadFile(filepath.Join(home, ".fakeclaude-models.json")); err == nil {
		if err := json.Unmarshal(b, &listing); err != nil {
			fmt.Fprintln(os.Stderr, "fakeclaude: "+err.Error())
			os.Exit(1)
		}
	}
}

// fullModel is the model claude runs when asked for name: a version's own id stays (unless it is retired), a short name
// becomes claude-<name>-fake.
func fullModel(name string) string {
	if v, ok := listing.Retired[name]; ok {
		return v
	}
	if strings.HasPrefix(name, "claude-") {
		return name
	}
	return "claude-" + name + "-fake"
}

// account is how initialize tells the login: its kind only.
func account() map[string]any {
	home, _ := os.UserHomeDir()
	if _, err := os.Stat(filepath.Join(home, ".fakeclaude-logged-out")); err == nil {
		return map[string]any{"tokenSource": "none", "apiProvider": "firstParty"}
	}
	return map[string]any{"email": "private@example.com", "subscriptionType": "Claude Max", "apiProvider": "firstParty"}
}

func logControl(subtype, model string) {
	if f := os.Getenv("FAKECLAUDE_CONTROL_LOG"); f != "" {
		if fh, err := os.OpenFile(f, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600); err == nil {
			fmt.Fprintln(fh, strings.TrimSpace(fmt.Sprint(os.Getpid(), " ", subtype, " ", model)))
			fh.Close()
		}
	}
}

func run(args []string) {
	f := parse(args)
	readListing()
	defer logControl("exit", "")
	model := fullModel(f.model)
	sized := model // the model get_context_usage tells the size of
	sess := openSession(f)
	lines := make(chan inbound)
	go func() {
		sc := bufio.NewScanner(os.Stdin)
		sc.Buffer(make([]byte, 0, 64<<10), 64<<20)
		for sc.Scan() {
			var in inbound
			if json.Unmarshal(sc.Bytes(), &in) != nil {
				continue
			}
			// claude answers initialize at once, also while a turn runs (measured on 2.1.333).
			if in.Type == "control_request" && in.Request.Subtype == "initialize" {
				logControl("initialize", "")
				if listing.Silent == "initialize" {
					continue
				}
				answer := map[string]any{"commands": fakeCommands(f)}
				if listing.Models != nil {
					answer["models"], answer["claude_code_version"], answer["account"] = listing.Models, version(), account()
				}
				emit(map[string]any{"type": "control_response", "response": map[string]any{"subtype": "success", "request_id": in.RequestID, "response": answer}})
				continue
			}
			lines <- in
		}
		close(lines)
	}()
	if stale := os.Getenv("FAKECLAUDE_STALE_TASK"); stale != "" {
		turnMu.Lock()
		go func() {
			defer turnMu.Unlock()
			time.Sleep(300 * time.Millisecond)
			settleStale(strings.Split(stale, ","), sess, model)
		}()
	}
	sigint := make(chan os.Signal, 1)
	signal.Notify(sigint, os.Interrupt)
	for {
		select {
		case <-sigint:
			os.Exit(0)
		case in, ok := <-lines:
			if !ok {
				return
			}
			switch in.Type {
			case "control_request":
				switch sub := in.Request.Subtype; {
				case (sub == "set_model" || sub == "apply_flag_settings") && os.Getenv("FAKECLAUDE_REFUSE_SWITCH") == "1":
					emit(map[string]any{"type": "control_response", "response": map[string]any{"subtype": "error", "request_id": in.RequestID,
						"error": "Model '" + in.Request.Model + "' not found", "error_code": "not_found", "model": model}})
				case sub == "set_model":
					model = fullModel(in.Request.Model)
					emit(map[string]any{"type": "control_response", "response": map[string]any{"subtype": "success", "request_id": in.RequestID, "response": map[string]any{"model": model}}})
				case sub == "apply_flag_settings":
					if v, ok := in.Request.Settings["effortLevel"]; ok {
						f.effort, _ = v.(string)
					}
					if v, ok := in.Request.Settings["model"].(string); ok {
						sized = v
					}
					emit(map[string]any{"type": "control_response", "response": map[string]any{"subtype": "success", "request_id": in.RequestID}})
				case sub == "get_context_usage":
					logControl(sub, sized)
					if listing.Silent == "sizes" {
						break
					}
					size, ok := listing.Sizes[sized]
					if !ok {
						size = 1000000
					}
					emit(map[string]any{"type": "control_response", "response": map[string]any{"subtype": "success", "request_id": in.RequestID,
						"response": map[string]any{"model": sized, "rawMaxTokens": size, "maxTokens": size, "totalTokens": 120}}})
				case sub == "get_settings":
					logControl(sub, "")
					emit(map[string]any{"type": "control_response", "response": map[string]any{"subtype": "success", "request_id": in.RequestID,
						"response": map[string]any{"applied": map[string]any{"model": model, "effort": f.effort}}}})
				case sub == "stop_task" && stopSilent(in.Request.TaskID):
					// No answer, and the task goes on.
				case sub == "stop_task":
					if refusal := stopRefusal(in.Request.TaskID); refusal != "" {
						emit(map[string]any{"type": "control_response", "response": map[string]any{"subtype": "error", "request_id": in.RequestID, "error": refusal}})
						break
					}
					emit(map[string]any{"type": "control_response", "response": map[string]any{"subtype": "success", "request_id": in.RequestID, "response": map[string]any{}}})
					go endTask(in.Request.TaskID, false, sess, model)
				default:
					emit(map[string]any{"type": "control_response", "response": map[string]any{"subtype": "success", "request_id": in.RequestID, "response": map[string]any{}}})
				}
			case "user":
				if os.Getenv("FAKECLAUDE_NO_INIT") == "1" {
					continue
				}
				text, images := content(in.Message.Content)
				turnMu.Lock()
				prior := sess.count
				sess.record(text)
				turn(f, sess, model, text, images, prior, lines, sigint)
				turnMu.Unlock()
				runWaiting(sess, model)
			}
		}
	}
}

func content(raw json.RawMessage) (string, int) {
	var s string
	if json.Unmarshal(raw, &s) == nil {
		return s, 0
	}
	var blocks []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}
	_ = json.Unmarshal(raw, &blocks)
	text, images := "", 0
	for _, b := range blocks {
		switch b.Type {
		case "text":
			text += b.Text
		case "image":
			images++
		}
	}
	return text, images
}

func turn(f flags, sess *session, model, text string, images, prior int, lines chan inbound, sigint chan os.Signal) {
	var servers []map[string]string
	for _, name := range f.mcp {
		servers = append(servers, map[string]string{"name": name, "status": "connected"})
	}
	var names []string
	for _, c := range fakeCommands(f) {
		names = append(names, c["name"].(string))
	}
	emit(map[string]any{"type": "system", "subtype": "init", "session_id": sess.id, "model": model, "claude_code_version": version(),
		"tools": f.tools, "skills": f.skills, "slash_commands": names, "terminal_slash_commands": []string{"color"}, "mcp_servers": servers,
		"permissionMode": "bypassPermissions", "apiKeySource": "none"})
	if text == "/compact" || strings.HasPrefix(text, "/compact ") {
		// As claude 2.1.333 compacts: a status, the boundary with the context before and after, a new init, the summary
		// as a user message, and a result with no text.
		emit(map[string]any{"type": "system", "subtype": "status", "status": "compacting", "session_id": sess.id})
		emit(map[string]any{"type": "system", "subtype": "status", "status": nil, "compact_result": "success", "session_id": sess.id})
		emit(map[string]any{"type": "system", "subtype": "init", "session_id": sess.id, "model": model, "claude_code_version": version(), "tools": f.tools, "skills": f.skills, "mcp_servers": servers})
		emit(map[string]any{"type": "system", "subtype": "compact_boundary", "session_id": sess.id,
			"compact_metadata": map[string]any{"trigger": "manual", "pre_tokens": 9000, "post_tokens": 1200}})
		emit(map[string]any{"type": "user", "parent_tool_use_id": nil, "message": map[string]any{"role": "user", "content": "Summary: " + strings.TrimSpace(strings.TrimPrefix(text, "/compact"))}})
		emit(map[string]any{"type": "user", "parent_tool_use_id": nil, "message": map[string]any{"role": "user", "content": "<local-command-stdout>Compacted </local-command-stdout>"}})
		result(map[string]any{"subtype": "success", "is_error": false, "result": "", "num_turns": 0, "terminal_reason": "completed"}, map[string]any{})
		return
	}
	emit(map[string]any{"type": "system", "subtype": "status", "status": "requesting", "session_id": sess.id})
	emit(map[string]any{"type": "some_future_type", "payload": "ignored"})
	body := text
	if rest, ok := strings.CutPrefix(text, "Run ID for this turn: "); ok {
		if _, after, found := strings.Cut(rest, "\n"); found {
			body = after
		}
	}
	cmd, arg, _ := strings.Cut(body, " ")
	usage := map[string]any{model: map[string]any{"inputTokens": 10, "outputTokens": 5, "cacheReadInputTokens": 3, "cacheCreationInputTokens": 2, "thinkingTokens": 0, "costUSD": 0.01}}
	switch cmd {
	case "fake:history":
		reply(model, fmt.Sprintf("history=%d", prior))
	case "fake:version":
		reply(model, "version="+version())
	case "fake:env":
		reply(model, envReport())
	case "fake:args":
		b, _ := json.Marshal(os.Args[1:])
		reply(model, string(b))
	case "fake:images":
		reply(model, fmt.Sprintf("images=%d", images))
	case "fake:tool":
		id := "toolu_fake_1"
		stream(nil, map[string]any{"type": "message_start", "message": map[string]any{"id": "msg_tool", "model": model}})
		stream(nil, map[string]any{"type": "content_block_start", "index": 0, "content_block": map[string]any{"type": "tool_use", "id": id, "name": "Bash", "input": map[string]any{}}})
		emit(map[string]any{"type": "assistant", "parent_tool_use_id": nil, "message": map[string]any{"id": "msg_tool", "model": model, "content": []any{map[string]any{"type": "tool_use", "id": id, "name": "Bash", "input": map[string]any{"command": arg}}}}})
		emit(map[string]any{"type": "user", "parent_tool_use_id": nil, "message": map[string]any{"role": "user", "content": []any{map[string]any{"type": "tool_result", "tool_use_id": id, "content": "ok", "is_error": false}}}})
		reply(model, "ran")
	case "fake:tool2":
		// The tool call appears only in the full assistant message (no content_block_start).
		id := "toolu_fake_2"
		emit(map[string]any{"type": "assistant", "parent_tool_use_id": nil, "message": map[string]any{"id": "msg_tool2", "model": model, "content": []any{map[string]any{"type": "tool_use", "id": id, "name": "Bash", "input": map[string]any{"command": arg}}}}})
		emit(map[string]any{"type": "user", "parent_tool_use_id": nil, "message": map[string]any{"role": "user", "content": []any{map[string]any{"type": "tool_result", "tool_use_id": id, "content": "ok", "is_error": true}}}})
		reply(model, "ran2")
	case "fake:files":
		tools := []any{
			map[string]any{"type": "tool_use", "id": "toolu_read", "name": "Read", "input": map[string]any{"file_path": "/w/a.go", "offset": 3}},
			map[string]any{"type": "tool_use", "id": "toolu_edit", "name": "Edit", "input": map[string]any{"file_path": "/w/b.go", "old_string": "PRIVATE", "new_string": "PRIVATE"}},
			map[string]any{"type": "tool_use", "id": "toolu_nb", "name": "NotebookEdit", "input": map[string]any{"notebook_path": "/w/n.ipynb", "new_source": "PRIVATE"}},
			map[string]any{"type": "tool_use", "id": "toolu_grep", "name": "Grep", "input": map[string]any{"pattern": "func main", "path": "PRIVATE"}},
			map[string]any{"type": "tool_use", "id": "toolu_glob", "name": "Glob", "input": map[string]any{"pattern": "**/*.go"}},
			map[string]any{"type": "tool_use", "id": "toolu_web", "name": "WebSearch", "input": map[string]any{"query": "go 1.27 release"}},
		}
		emit(map[string]any{"type": "assistant", "parent_tool_use_id": nil, "message": map[string]any{"id": "msg_files", "model": model, "content": tools}})
		for _, tool := range tools {
			id := tool.(map[string]any)["id"]
			emit(map[string]any{"type": "user", "parent_tool_use_id": nil, "message": map[string]any{"role": "user", "content": []any{map[string]any{"type": "tool_result", "tool_use_id": id, "content": "PRIVATE", "is_error": false}}}})
		}
		reply(model, "files")
	case "fake:segments", "fake:slowsegments":
		var wait time.Duration
		if cmd == "fake:slowsegments" {
			durText, rest, _ := strings.Cut(arg, " ")
			wait, _ = time.ParseDuration(durText)
			arg = rest
		}
		if arg == "" {
			arg = "one|two|three"
		}
		parts := strings.Split(arg, "|")
		for i, part := range parts[:len(parts)-1] {
			if i > 0 {
				time.Sleep(wait)
			}
			say(model, fmt.Sprintf("msg_seg_%d", i+1), part, fmt.Sprintf("echo %d", i+1))
		}
		if len(parts) > 1 {
			time.Sleep(wait)
		}
		reply(model, parts[len(parts)-1])
	case "fake:bigline":
		// One very long line of output, then nothing more (if the reader stops reading, this blocks).
		stream(nil, map[string]any{"type": "content_block_delta", "index": 0, "delta": map[string]any{"type": "text_delta", "text": strings.Repeat("x", 8192)}})
		time.Sleep(30 * time.Second)
		return
	case "fake:subagent":
		parent := "toolu_task"
		stream(&parent, map[string]any{"type": "content_block_delta", "index": 0, "delta": map[string]any{"type": "text_delta", "text": "SUBAGENT"}})
		reply(model, "main")
	case "fake:error":
		result(map[string]any{"subtype": "success", "is_error": true, "result": arg, "terminal_reason": "model_error", "api_error_status": 500}, usage)
		return
	case "fake:notloggedin":
		result(map[string]any{"subtype": "success", "is_error": true, "result": "Not logged in · Please run /login", "terminal_reason": "api_error", "api_error_status": nil}, map[string]any{})
		return
	case "fake:ask", "fake:askbrowser", "fake:askdrawing":
		if f.promptTool != "stdio" {
			reply(model, "sandbox-denied")
			break
		}
		req := map[string]any{"subtype": "can_use_tool", "tool_name": "Bash",
			"display_name": "Bash", "input": map[string]any{"command": arg, "description": "Run " + arg}, "description": "Run " + arg,
			"decision_reason_type": "subcommandResults", "tool_use_id": "toolu_ask"}
		if cmd == "fake:askbrowser" {
			req = map[string]any{"subtype": "can_use_tool", "tool_name": "mcp__loop-now-browser__tabs_create", "display_name": "tabs_create",
				"input": map[string]any{"url": arg}, "description": "loop-now-browser - tabs_create (MCP)", "decision_reason_type": "other",
				"tool_use_id": "toolu_ask"}
		}
		if cmd == "fake:askdrawing" {
			req = map[string]any{"subtype": "can_use_tool", "tool_name": "mcp__loop-now-drawings__" + arg, "display_name": arg,
				"input": map[string]any{}, "description": "loop-now-drawings - " + arg + " (MCP)", "decision_reason_type": "other",
				"tool_use_id": "toolu_ask"}
		}
		emit(map[string]any{"type": "control_request", "request_id": "perm-1", "request": req})
	ask:
		for in := range lines {
			switch {
			case in.Type == "control_response" && in.Response.RequestID == "perm-1":
				if in.Response.Response.Behavior == "allow" {
					reply(model, "allowed")
				} else {
					reply(model, "denied: "+in.Response.Response.Message)
				}
				break ask
			case in.Type == "control_request" && in.Request.Subtype == "interrupt":
				emit(map[string]any{"type": "control_response", "response": map[string]any{"subtype": "success", "request_id": in.RequestID, "response": map[string]any{}}})
				emit(map[string]any{"type": "control_cancel_request", "request_id": "perm-1"})
				result(map[string]any{"subtype": "error_during_execution", "is_error": true, "result": nil, "terminal_reason": "aborted_streaming"}, map[string]any{})
				return
			}
		}
	case "fake:slow", "fake:noack":
		if arg != "" {
			say(model, "msg_slow_before", arg, "echo before")
		}
		stream(nil, map[string]any{"type": "message_start", "message": map[string]any{"id": "msg_slow", "model": model}})
		stream(nil, map[string]any{"type": "content_block_start", "index": 0, "content_block": map[string]any{"type": "text", "text": ""}})
		tick := time.NewTicker(50 * time.Millisecond)
		defer tick.Stop()
		deadline := time.After(30 * time.Second)
		for {
			select {
			case <-tick.C:
				stream(nil, map[string]any{"type": "content_block_delta", "index": 0, "delta": map[string]any{"type": "text_delta", "text": "."}})
			case in := <-lines:
				if in.Type == "control_request" && in.Request.Subtype == "interrupt" && cmd == "fake:slow" {
					emit(map[string]any{"type": "control_response", "response": map[string]any{"subtype": "success", "request_id": in.RequestID, "response": map[string]any{"still_queued": []any{}}}})
					emit(map[string]any{"type": "user", "parent_tool_use_id": nil, "message": map[string]any{"role": "user", "content": []any{map[string]any{"type": "text", "text": "[Request interrupted by user]"}}}})
					result(map[string]any{"subtype": "error_during_execution", "is_error": true, "result": nil, "terminal_reason": "aborted_streaming", "errors": []string{"[ede_diagnostic] interrupted"}}, map[string]any{})
					return
				}
			case <-sigint:
				result(map[string]any{"subtype": "error_during_execution", "is_error": true, "result": nil, "terminal_reason": "aborted_streaming"}, map[string]any{})
				time.Sleep(100 * time.Millisecond)
				os.Exit(0)
			case <-deadline:
				reply(model, "slow-done")
				return
			}
		}
	case "fake:exit":
		if arg != "" {
			say(model, "msg_exit_before", arg, "echo before")
		}
		stream(nil, map[string]any{"type": "message_start", "message": map[string]any{"id": "msg_exit", "model": model}})
		stream(nil, map[string]any{"type": "content_block_delta", "index": 0, "delta": map[string]any{"type": "text_delta", "text": "partial"}})
		fmt.Fprintln(os.Stderr, "fakeclaude: crashing on purpose")
		os.Exit(3)
	case "fake:ratelimit":
		emit(map[string]any{"type": "rate_limit_event", "rate_limit_info": map[string]any{"status": "allowed", "rateLimitType": "five_hour", "resetsAt": 1794382800}})
		reply(model, "limited")
	case "fake:background":
		durText, command, _ := strings.Cut(arg, " ")
		dur, _ := time.ParseDuration(durText)
		startTask(dur, command, false, sess, model)
		if d, err := time.ParseDuration(os.Getenv("FAKECLAUDE_REPLY_DELAY")); err == nil {
			time.Sleep(d)
		}
		reply(model, "started")
	case "fake:lose":
		id, status, _ := strings.Cut(arg, " ")
		loseTask(id, status)
		reply(model, "lost")
	case "fake:wait":
		dur, _ := time.ParseDuration(arg)
		time.Sleep(dur)
		reply(model, "waited")
	case "fake:context":
		tokens := sess.context()
		lastReply = fmt.Sprintf("context=%d", tokens)
		stream(nil, map[string]any{"type": "message_start", "message": map[string]any{"id": "msg_context", "model": model,
			"usage": map[string]any{"input_tokens": tokens, "cache_creation_input_tokens": 0, "cache_read_input_tokens": 0, "output_tokens": 1}}})
		stream(nil, map[string]any{"type": "content_block_start", "index": 0, "content_block": map[string]any{"type": "text", "text": ""}})
		stream(nil, map[string]any{"type": "content_block_delta", "index": 0, "delta": map[string]any{"type": "text_delta", "text": lastReply}})
		emit(map[string]any{"type": "assistant", "parent_tool_use_id": nil, "message": map[string]any{"id": "msg_context", "model": model, "content": []any{map[string]any{"type": "text", "text": lastReply}}}})
		stream(nil, map[string]any{"type": "message_delta", "delta": map[string]any{"stop_reason": "end_turn"}, "usage": map[string]any{"output_tokens": 5}})
		stream(nil, map[string]any{"type": "message_stop"})
	case "fake:model":
		reply(model, "model="+model+" effort="+f.effort)
	case "fake:streamcalls":
		id := "toolu_stream_1"
		start := func(msg string, input, write, read int) {
			stream(nil, map[string]any{"type": "message_start", "message": map[string]any{"id": msg, "model": model,
				"usage": map[string]any{"input_tokens": input, "cache_creation_input_tokens": write, "cache_read_input_tokens": read, "output_tokens": 1}}})
			time.Sleep(40 * time.Millisecond)
		}
		end := func(output int) {
			stream(nil, map[string]any{"type": "message_delta", "delta": map[string]any{"stop_reason": "end_turn"}, "usage": map[string]any{"output_tokens": output}})
			stream(nil, map[string]any{"type": "message_stop"})
		}
		start("msg_stream_1", 120, 800, 15000)
		stream(nil, map[string]any{"type": "content_block_start", "index": 0, "content_block": map[string]any{"type": "thinking", "thinking": ""}})
		time.Sleep(60 * time.Millisecond) // an empty thinking block is no output yet
		stream(nil, map[string]any{"type": "content_block_delta", "index": 0, "delta": map[string]any{"type": "thinking_delta", "thinking": "plan"}})
		time.Sleep(80 * time.Millisecond)
		stream(nil, map[string]any{"type": "content_block_start", "index": 1, "content_block": map[string]any{"type": "tool_use", "id": id, "name": "Bash", "input": map[string]any{}}})
		emit(map[string]any{"type": "assistant", "parent_tool_use_id": nil, "message": map[string]any{"id": "msg_stream_1", "model": model, "content": []any{map[string]any{"type": "tool_use", "id": id, "name": "Bash", "input": map[string]any{"command": "true"}}}}})
		end(42)
		time.Sleep(60 * time.Millisecond)
		emit(map[string]any{"type": "user", "parent_tool_use_id": nil, "message": map[string]any{"role": "user", "content": []any{map[string]any{"type": "tool_result", "tool_use_id": id, "content": "ok", "is_error": false}}}})
		start("msg_stream_2", 30, 0, 15950)
		lastReply = "streamed"
		stream(nil, map[string]any{"type": "content_block_start", "index": 0, "content_block": map[string]any{"type": "text", "text": ""}})
		time.Sleep(60 * time.Millisecond) // an empty text block is no output yet
		stream(nil, map[string]any{"type": "content_block_delta", "index": 0, "delta": map[string]any{"type": "text_delta", "text": "stream"}})
		time.Sleep(80 * time.Millisecond)
		stream(nil, map[string]any{"type": "content_block_delta", "index": 0, "delta": map[string]any{"type": "text_delta", "text": "ed"}})
		end(25)
		usage = map[string]any{model: map[string]any{"inputTokens": 150, "outputTokens": 67, "cacheReadInputTokens": 30950, "cacheCreationInputTokens": 800, "contextWindow": 200000}}
		result(map[string]any{"subtype": "success", "is_error": false, "result": lastReply, "terminal_reason": "completed", "modelUsage": usage}, usage)
		return
	case "fake:autocompact":
		id := "toolu_fake_ac"
		emit(map[string]any{"type": "assistant", "parent_tool_use_id": nil, "message": map[string]any{"id": "msg_ac", "model": model, "content": []any{map[string]any{"type": "tool_use", "id": id, "name": "Bash", "input": map[string]any{"command": "true"}}}}})
		emit(map[string]any{"type": "user", "parent_tool_use_id": nil, "message": map[string]any{"role": "user", "content": []any{map[string]any{"type": "tool_result", "tool_use_id": id, "content": "ok", "is_error": false}}}})
		emit(map[string]any{"type": "system", "subtype": "status", "status": "compacting", "session_id": sess.id})
		emit(map[string]any{"type": "system", "subtype": "status", "status": nil, "compact_result": "success", "session_id": sess.id})
		emit(map[string]any{"type": "system", "subtype": "compact_boundary", "session_id": sess.id,
			"compact_metadata": map[string]any{"trigger": "auto", "pre_tokens": 160000, "post_tokens": 15000}})
		emit(map[string]any{"type": "user", "parent_tool_use_id": nil, "message": map[string]any{"role": "user", "content": "Summary: the work so far"}})
		reply(model, "compacted")
	case "fake:usage2":
		usage["claude-helper-fake"] = map[string]any{"inputTokens": 1, "outputTokens": 1, "cacheReadInputTokens": 0, "cacheCreationInputTokens": 0, "thinkingTokens": 7}
		reply(model, "two models")
	case "fake:calls":
		call := func(parent *string, id, model string, input, write, read int, blocks ...any) {
			u := map[string]any{"input_tokens": input, "cache_creation_input_tokens": write, "cache_read_input_tokens": read, "output_tokens": 1}
			for _, b := range blocks {
				emit(map[string]any{"type": "assistant", "parent_tool_use_id": parent, "message": map[string]any{"id": id, "model": model, "content": []any{b}, "usage": u}})
			}
		}
		toolDone := func(id string) {
			emit(map[string]any{"type": "user", "parent_tool_use_id": nil, "message": map[string]any{"role": "user", "content": []any{map[string]any{"type": "tool_result", "tool_use_id": id, "content": "ok", "is_error": false}}}})
		}
		read := func(id, path string) any {
			return map[string]any{"type": "tool_use", "id": id, "name": "Read", "input": map[string]any{"file_path": path}}
		}
		call(nil, "msg_call_1", model, 2, 1000, 9000, map[string]any{"type": "thinking", "thinking": "first"}, read("toolu_call_1", "/w/f1.txt"))
		toolDone("toolu_call_1")
		parent := "toolu_call_1"
		call(&parent, "msg_call_sub", "claude-helper-fake", 5, 0, 50000, map[string]any{"type": "text", "text": "SUBAGENT"})
		call(nil, "msg_call_2", model, 3, 200, 10000, read("toolu_call_2", "/w/f2.txt"))
		toolDone("toolu_call_2")
		call(nil, "msg_call_synthetic", "<synthetic>", 0, 0, 0, map[string]any{"type": "text", "text": "No response requested."})
		lastReply = "summed"
		call(nil, "msg_call_3", model, 1, 300, 10200, map[string]any{"type": "text", "text": lastReply})
		usage = map[string]any{
			model + "[1m]":       map[string]any{"inputTokens": 6, "outputTokens": 3, "cacheReadInputTokens": 29200, "cacheCreationInputTokens": 1500},
			"claude-helper-fake": map[string]any{"inputTokens": 5, "outputTokens": 1, "cacheReadInputTokens": 50000, "cacheCreationInputTokens": 0},
		}
	default:
		reply(model, "echo: "+text)
	}
	result(map[string]any{"subtype": "success", "is_error": false, "result": lastReply, "terminal_reason": "completed"}, usage)
}

var lastReply string

func stream(parent *string, event map[string]any) {
	emit(map[string]any{"type": "stream_event", "event": event, "parent_tool_use_id": parent})
}

// reply gives a reply as streamed text plus the full assistant message.
func reply(model, text string) {
	lastReply = text
	stream(nil, map[string]any{"type": "message_start", "message": map[string]any{"id": "msg_reply", "model": model}})
	stream(nil, map[string]any{"type": "content_block_start", "index": 0, "content_block": map[string]any{"type": "text", "text": ""}})
	for _, part := range splitHalf(text) {
		stream(nil, map[string]any{"type": "content_block_delta", "index": 0, "delta": map[string]any{"type": "text_delta", "text": part}})
	}
	emit(map[string]any{"type": "assistant", "parent_tool_use_id": nil, "message": map[string]any{"id": "msg_reply", "model": model, "content": []any{map[string]any{"type": "text", "text": text}}}})
	stream(nil, map[string]any{"type": "message_stop"})
}

// say gives one model message (id) as claude 2.1.333 streams it when it talks before a command: a text block (streamed,
// then its full assistant message), then a Bash tool call running command (its full assistant message too), and the
// tool's result.
func say(model, id, text, command string) {
	tool := "toolu_" + id
	stream(nil, map[string]any{"type": "message_start", "message": map[string]any{"id": id, "model": model}})
	stream(nil, map[string]any{"type": "content_block_start", "index": 0, "content_block": map[string]any{"type": "text", "text": ""}})
	for _, part := range splitHalf(text) {
		stream(nil, map[string]any{"type": "content_block_delta", "index": 0, "delta": map[string]any{"type": "text_delta", "text": part}})
	}
	stream(nil, map[string]any{"type": "content_block_stop", "index": 0})
	emit(map[string]any{"type": "assistant", "parent_tool_use_id": nil, "message": map[string]any{"id": id, "model": model, "content": []any{map[string]any{"type": "text", "text": text}}}})
	stream(nil, map[string]any{"type": "content_block_start", "index": 1, "content_block": map[string]any{"type": "tool_use", "id": tool, "name": "Bash", "input": map[string]any{}}})
	stream(nil, map[string]any{"type": "content_block_stop", "index": 1})
	emit(map[string]any{"type": "assistant", "parent_tool_use_id": nil, "message": map[string]any{"id": id, "model": model, "content": []any{map[string]any{"type": "tool_use", "id": tool, "name": "Bash", "input": map[string]any{"command": command}}}}})
	stream(nil, map[string]any{"type": "message_delta", "delta": map[string]any{"stop_reason": "tool_use"}})
	stream(nil, map[string]any{"type": "message_stop"})
	emit(map[string]any{"type": "user", "parent_tool_use_id": nil, "message": map[string]any{"role": "user", "content": []any{map[string]any{"type": "tool_result", "tool_use_id": tool, "content": "ok", "is_error": false}}}})
}

func splitHalf(s string) []string {
	r := []rune(s)
	if len(r) < 2 {
		return []string{s}
	}
	return []string{string(r[:len(r)/2]), string(r[len(r)/2:])}
}

func result(fields map[string]any, usage map[string]any) {
	m := map[string]any{"type": "result", "num_turns": 1, "total_cost_usd": 0.01, "model_usage_since_last_result": usage, "session_id": "x"}
	for k, v := range fields {
		m[k] = v
	}
	emit(m)
}

// envReport lists the environment variables the platform cares about: directories, PATH, loopctl, and Anthropic/Claude
// variable names that must not be present.
func envReport() string {
	var forbidden []string
	for _, kv := range os.Environ() {
		k, _, _ := strings.Cut(kv, "=")
		if strings.HasPrefix(k, "ANTHROPIC_") || strings.HasPrefix(k, "CLAUDE") {
			forbidden = append(forbidden, k)
		}
	}
	sort.Strings(forbidden)
	cwd, _ := os.Getwd()
	b, _ := json.Marshal(map[string]any{"HOME": os.Getenv("HOME"), "TMPDIR": os.Getenv("TMPDIR"), "PATH": os.Getenv("PATH"),
		"LOOPCTL_AGENT_URL": os.Getenv("LOOPCTL_AGENT_URL"), "hasToken": os.Getenv("LOOPCTL_AGENT_TOKEN") != "", "forbidden": forbidden, "cwd": cwd,
		"PI_CODING_AGENT_DIR": os.Getenv("PI_CODING_AGENT_DIR")})
	return string(b)
}

// settleStale reports background tasks of an earlier process as stopped, then gives the empty turn of its own that
// settles them; turnMu is held.
func settleStale(ids []string, sess *session, model string) {
	for _, id := range ids {
		emit(map[string]any{"type": "system", "subtype": "task_notification", "task_id": id, "tool_use_id": "toolu_" + id, "status": "stopped",
			"output_file": "", "summary": "Background command stopped", "session_id": sess.id})
	}
	emit(map[string]any{"type": "system", "subtype": "session_title_changed", "title": "Earlier work", "session_id": sess.id})
	emit(map[string]any{"type": "system", "subtype": "init", "session_id": sess.id, "model": model, "claude_code_version": version(), "tools": []string{}, "skills": []string{}, "mcp_servers": []any{}})
	result(map[string]any{"subtype": "success", "is_error": false, "result": "", "num_turns": 0, "terminal_reason": "completed"}, map[string]any{})
}

// startTask runs command with the Bash tool in the background for dur (see fake:background); own: in a turn of Claude
// Code's own.
func startTask(dur time.Duration, command string, own bool, sess *session, model string) *bgTask {
	tasksMu.Lock()
	nextBg++
	t := &bgTask{id: fmt.Sprintf("b%d", nextBg), toolUse: fmt.Sprintf("toolu_bg_%d", nextBg), command: command, own: own}
	t.outFile = filepath.Join(os.TempDir(), fmt.Sprintf("fakeclaude-%d-%s.output", os.Getpid(), t.id))
	tasks[t.id] = t
	list := backgroundList()
	tasksMu.Unlock()
	stream(nil, map[string]any{"type": "message_start", "message": map[string]any{"id": "msg_bg", "model": model}})
	stream(nil, map[string]any{"type": "content_block_start", "index": 0, "content_block": map[string]any{"type": "tool_use", "id": t.toolUse, "name": "Bash", "input": map[string]any{}}})
	emit(map[string]any{"type": "assistant", "parent_tool_use_id": nil, "message": map[string]any{"id": "msg_bg", "model": model, "content": []any{map[string]any{"type": "tool_use", "id": t.toolUse, "name": "Bash",
		"input": map[string]any{"command": command, "description": "Run it in the background", "run_in_background": true}}}}})
	emit(map[string]any{"type": "system", "subtype": "background_tasks_changed", "tasks": list, "session_id": sess.id})
	emit(map[string]any{"type": "system", "subtype": "task_started", "task_id": t.id, "tool_use_id": t.toolUse, "is_backgrounded": true, "task_type": "local_bash",
		"description": "Run it in the background", "session_id": sess.id})
	emit(map[string]any{"type": "user", "parent_tool_use_id": nil, "message": map[string]any{"role": "user", "content": []any{map[string]any{"type": "tool_result", "tool_use_id": t.toolUse,
		"content": "Command running in background with ID: " + t.id + ". Output is being written to: " + t.outFile, "is_error": false}}}})
	tasksMu.Lock()
	t.dur = dur
	if own {
		t.timer = time.AfterFunc(dur, func() { endTask(t.id, true, sess, model) })
	} else {
		waiting = append(waiting, t)
	}
	tasksMu.Unlock()
	return t
}

// runWaiting starts the time of the tasks the turn that has just ended started (those still running).
func runWaiting(sess *session, model string) {
	tasksMu.Lock()
	defer tasksMu.Unlock()
	for _, t := range waiting {
		if tasks[t.id] == t {
			t.timer = time.AfterFunc(t.dur, func() { endTask(t.id, true, sess, model) })
		}
	}
	waiting = nil
}

// backgroundList is the background_tasks_changed list of the running tasks; tasksMu is held.
func backgroundList() []any {
	list := []any{}
	for _, t := range tasks {
		list = append(list, map[string]any{"task_id": t.id, "task_type": "local_bash", "description": "Run it in the background", "tool_use_id": t.toolUse})
	}
	return list
}

// loseTask has a background task end without a word, as a task Loop Now was not told about: with no status Claude Code
// forgets it, otherwise it keeps it as ended with that status.
func loseTask(id, status string) {
	tasksMu.Lock()
	defer tasksMu.Unlock()
	t := tasks[id]
	delete(tasks, id)
	if t == nil {
		return
	}
	if t.timer != nil {
		t.timer.Stop()
	}
	waiting = slices.DeleteFunc(waiting, func(w *bgTask) bool { return w == t })
	if status != "" {
		endedTasks[id] = status
	}
}

// stopSilent reports whether stop_task of the task id goes unanswered (FAKECLAUDE_STOP_SILENT: 1 for every task, or
// the command of the one task).
func stopSilent(id string) bool {
	silent := os.Getenv("FAKECLAUDE_STOP_SILENT")
	if silent == "1" {
		return true
	}
	tasksMu.Lock()
	defer tasksMu.Unlock()
	t := tasks[id]
	return silent != "" && t != nil && t.command == silent
}

// stopRefusal is the error stop_task answers for a task that is not running, as claude 2.1.337 words it; empty for a
// running task.
func stopRefusal(id string) string {
	tasksMu.Lock()
	defer tasksMu.Unlock()
	if tasks[id] != nil {
		return ""
	}
	if status, ok := endedTasks[id]; ok {
		return "Task " + id + " is not running (status: " + status + ")"
	}
	return "No task found with ID: " + id + ". An ID of this shape is not looked up as an agent's name: send the agent's task ID."
}

// endTask ends a background task, completed (its time is up) or stopped (killed), as Claude Code reports it; when no
// turn is going on, Claude Code then replies by itself.
func endTask(id string, completed bool, sess *session, model string) {
	patch, status := "completed", "completed"
	if !completed {
		patch, status = "killed", "stopped"
	}
	tasksMu.Lock()
	t := tasks[id]
	delete(tasks, id)
	if t != nil {
		endedTasks[id] = patch
	}
	list := backgroundList()
	tasksMu.Unlock()
	if t == nil {
		return
	}
	if t.timer != nil {
		t.timer.Stop()
	}
	_ = os.WriteFile(t.outFile, []byte(strings.Repeat("noise\n", 1000)+"finished\n"), 0o600)
	emit(map[string]any{"type": "system", "subtype": "task_updated", "task_id": t.id, "patch": map[string]any{"status": patch, "end_time": time.Now().UnixMilli()}, "session_id": sess.id})
	emit(map[string]any{"type": "system", "subtype": "task_notification", "task_id": t.id, "tool_use_id": t.toolUse, "status": status, "output_file": t.outFile,
		"summary": "Background command \"Run it in the background\" " + status, "session_id": sess.id})
	emit(map[string]any{"type": "system", "subtype": "background_tasks_changed", "tasks": list, "session_id": sess.id})
	if t.own {
		// It ended while the turn of Claude Code's own that started it goes on: Claude Code replies about it after that
		// turn.
		go func() {
			turnMu.Lock()
			turnMu.Unlock()
			time.Sleep(500 * time.Millisecond)
			turnMu.Lock()
			defer turnMu.Unlock()
			ownTurn(sess, model)
		}()
		return
	}
	if !turnMu.TryLock() {
		return // the turn in progress takes the notification
	}
	defer turnMu.Unlock()
	if then, ok := strings.CutPrefix(t.command, "then:"); ok {
		emit(map[string]any{"type": "system", "subtype": "init", "session_id": sess.id, "model": model, "claude_code_version": version(), "tools": []string{}, "skills": []string{}, "mcp_servers": []any{}})
		dur, _ := time.ParseDuration(then)
		startTask(dur, "true", true, sess, model)
		time.Sleep(dur + 100*time.Millisecond)
		reply(model, "background done")
		result(map[string]any{"subtype": "success", "is_error": false, "result": "background done", "terminal_reason": "completed"},
			map[string]any{model: map[string]any{"inputTokens": 7, "outputTokens": 3, "cacheReadInputTokens": 0, "cacheCreationInputTokens": 0, "thinkingTokens": 0}})
		return
	}
	ownTurn(sess, model)
}

// ownTurn is a reply Claude Code gives by itself after a background task ended; turnMu is held.
func ownTurn(sess *session, model string) {
	emit(map[string]any{"type": "system", "subtype": "init", "session_id": sess.id, "model": model, "claude_code_version": version(), "tools": []string{}, "skills": []string{}, "mcp_servers": []any{}})
	reply(model, "background done")
	if os.Getenv("FAKECLAUDE_FOLLOWUP_NO_RESULT") == "1" {
		return // the reply's result is lost
	}
	result(map[string]any{"subtype": "success", "is_error": false, "result": "background done", "terminal_reason": "completed"},
		map[string]any{model: map[string]any{"inputTokens": 7, "outputTokens": 3, "cacheReadInputTokens": 0, "cacheCreationInputTokens": 0, "thinkingTokens": 0}})
}

// fakeCommands is the command list the fake answers initialize with, in the shape claude 2.1.333 gives: a few of its own
// (compact, context, clear with its aliases, model, color, which init calls terminal only), a project command, and its
// Skills (a plugin's described as "(<plugin>) ...").
func fakeCommands(f flags) []map[string]any {
	out := []map[string]any{
		{"name": "compact", "description": "Free up context by summarizing the conversation so far", "argumentHint": "<optional custom summarization instructions>", "builtin": true},
		{"name": "context", "description": "Show current context usage", "argumentHint": "", "builtin": true},
		{"name": "clear", "description": "Start a new session with empty context", "argumentHint": "[name]", "aliases": []string{"reset", "new"}, "builtin": true},
		{"name": "model", "description": "Set the AI model for Claude Code", "argumentHint": "<model>", "builtin": true},
		{"name": "color", "description": "Set the prompt bar color for this session", "argumentHint": "[red|blue]", "builtin": true},
		{"name": "probe-cmd", "description": "Probe project command (project)", "argumentHint": "<file>"},
	}
	for _, sk := range f.skills {
		desc := "A skill"
		if plugin, _, ok := strings.Cut(sk, ":"); ok {
			desc = "(" + plugin + ") A skill"
		}
		out = append(out, map[string]any{"name": sk, "description": desc, "argumentHint": ""})
	}
	return out
}
