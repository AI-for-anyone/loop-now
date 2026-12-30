// Command fakeacp is a fake Agent Client Protocol agent for tests, playing Grok or Antigravity (FAKEACP_FLAVOR=grok or
// agy; without it, agy when the executable's name starts with agy, otherwise grok): --version and models answer as those CLIs do, and any arguments containing stdio or acp serve
// the protocol (version 1) over stdio, without network access and without reading credentials. Sessions are saved
// under $FAKEACP_HOME/sessions once they have had a prompt. Loading an unknown session fails like Grok ("Path not
// found.") or, for agy, succeeds empty, as the real ones do. FAKEACP_LOAD_SILENT=1 replays a session's history but
// never answers session/load (as Grok sometimes does). $FAKEACP_HOME/.logged-out makes models report logged out and
// prompts fail with auth_required. $FAKEACP_HOME/.agy-models replaces the lines (id, tab, name) agy models lists.
// While $FAKEACP_HOME/.agy-unloaded exists, agy has no model list, as agy 1.5.20 when it cannot fetch it from its
// service: session/set_model answers -32602 "Unknown model ID: <id>" and agy models fails. $FAKEACP_HOME/.agy-refused
// lists the model ids agy's session/set_model refuses (-32602), one per line, each with agy's message after a tab, or
// "Unknown model ID: <id>" without one.
// FAKEACP_ARGS_FILE gets one line per start (JSON: arguments and environment).
// With FAKEACP_NATIVE_HOME every new session also leaves the records the real CLI keeps under its HOME, even with no
// prompt: agy .gemini/antigravity-cli/conversations/<id>.db (with -wal) and brain/<id>/, Grok
// .grok/sessions/<escaped cwd>/<id>/; Grok also appends each prompt to .grok/sessions/<escaped cwd>/prompt_history.jsonl.
// FAKEACP_SLOW (a duration) delays --version and models; FAKEACP_HANG=grok or agy makes them hang for that flavor.
// While $FAKEACP_HOME/.models-wait exists, models does not answer.
// It plays agy 1.5.14 or Grok 1.0.88, or the version of the release fakerelease laid it out as.
//
// The first "fake:" word of a prompt decides the reply:
//
//	fake:history      reply history=<earlier prompts in this session>
//	fake:config       reply with the session's settings (JSON: cwd, MCP server names, the MCP servers as given (name,
//	                  command, args, the names of their env variables), model, effort, start arguments, mode set with
//	                  session/set_mode); a new agy session offers the modes default, accept-edits, auto
//	                  and plan, a Grok one none. Grok's model and effort are the ones it started with (--model,
//	                  --reasoning-effort) until session/set_config_option changes them; agy's model is the one
//	                  session/set_model chose.
//	fake:env          reply with the environment variables the platform cares about (JSON)
//	fake:images       reply images=<number of images>
//	fake:tool <cmd>   run one execute tool call, then reply ran
//	fake:toolfail     run one tool call that fails, then reply ran
//	fake:toolopen     start one execute tool call and never report its end, then reply ran
//	fake:background <durations>
//	                  as agy's run_command moved to the background: start one command (kind execute) per word, reply
//	                  backgrounded and end the prompt with usage_update. Each command ends after its duration, with
//	                  no prompt open (tool_call_update completed); the agent then replies by itself, "reported <n>"
//	                  for the n commands that ended before that reply began, and ends the reply with usage_update.
//	                  The word lost never reports its end; daemon starts a daemon command that never ends; now
//	                  ends before the prompt does (its end comes within the prompt, as agy's for a quick command).
//	                  <d1>+<d2> runs a command for d1, and the reply the agent gives by itself about it starts another
//	                  command for d2 (as agy does in its own reply, with no prompt open), still running when that reply
//	                  ends; its end brings another reply of the agent's own.
//	                  FAKEACP_WAKE_DELAY (a duration) is how long such a reply takes to begin and to finish.
//	                  session/cancel ends the session's commands still running, without a word.
//	fake:bgtask <dur> <cmd>
//	                  as Grok's run_terminal_command moved to the background: the tool call completes at once,
//	                  _x.ai/task_backgrounded and a background_tasks list follow, reply started. After <dur> (or on
//	                  _x.ai/task/kill {sessionId, taskId}) the task ends: _x.ai/task_completed with its snapshot, an
//	                  updated list, and Grok replies by itself in a prompt of its own (_x.ai/queue/changed runningPromptId
//	                  task-completed-<task id>, text "background done", turn_completed with its usage) once no prompt of
//	                  the client runs. With none running, that prompt is announced before the task's end, as the real one
//	                  does.
//	fake:losetasks    Grok forgets its background tasks without a word (no task_completed; killing one answers outcome
//	                  not_found, as grok 2.0.5 does for a task it does not have), then reply lost. FAKEACP_KILL_SILENT=1
//	                  leaves _x.ai/task/kill unanswered and the task running; =<command> does so only for the task
//	                  running that command.
//	fake:calls        two model calls, each ended by usage_update as agy 1.5.14 sends them (used 12000 then 12500, size
//	                  1048576): a thought 40 ms after the prompt, an execute tool call, the first usage_update 80 ms on,
//	                  the tool's end 60 ms after it; 40 ms on the reply, streamed over 80 ms, and the second
//	                  usage_update; the result's usage covers both calls (agy's shape), reply called
//	fake:multicall    reply called (an empty text chunk first), the result's usage saying 3 model calls (Grok's shape, also
//	                  for agy), with no usage_update
//	fake:partialusage reply partial, one usage_update (used 1022, size 1048576), the result's usage with only inputTokens
//	                  999 and outputTokens 23
//	fake:texttool     reply some text, run one execute tool call, then reply ran (text on both sides of a tool call)
//	fake:permission   ask for permission, then reply permission=<chosen option>
//	fake:elicit [multi|both|text|url]
//	                  ask a single choice, multiple choice, both, free text or an unsupported URL and echo the result
//	fake:askbrowser <tool>
//	                  ask for permission to use Loop Now's browser tool <tool> as the CLI asks about an MCP tool (agy:
//	                  name mcp_loop-now-browser_<tool>, title "Run mcp_loop-now-browser_<tool>"; Grok: title
//	                  loop-now-browser__<tool>; kind other), then reply permission=<chosen option>
//	fake:askdrawing <tool>
//	                  the same for Loop Now's drawing tool <tool> (server loop-now-drawings)
//	fake:mcp <server> <tool>
//	                  start the session's MCP server <server> as the CLI does, call its tool <tool> without arguments and
//	                  reply with the text of the answer. Grok gives a server only HOME, PATH, SHELL and USER of its own
//	                  environment (measured on 2.0.25), agy all of it; both add the variables given with the session. The
//	                  tool call is titled "Run mcp_<server>_<tool>" by agy; Grok's is its use_tool, with <server>__<tool>
//	                  in the input.
//	fake:sleep <dur>  wait for the duration (the word after it), or until cancelled, then reply slept
//	fake:slow         stream a dot every 50ms until cancelled
//	fake:noack        the same, but ignore session/cancel
//	fake:refusal      stop with refusal
//	fake:cancelled    stop with cancelled, though the client did not cancel (with /compact: no compaction)
//	fake:limit <reason> stop at an ACP token or turn-request limit without compacting
//	fake:omit-reason  answer session/prompt without a stopReason and leave the session uncompressed
//	fake:autocompact  Grok: compact the context by itself in the middle of the prompt, as Grok 2.0.5 says it does over
//	                  stdio: _x.ai/session_notification auto_compact_started (tokens_used 170000, context_window 200000,
//	                  percentage 85), then auto_compact_completed (tokens_before 170000, tokens_after 21000), first for
//	                  a sub-agent's session, then for this one; agy says nothing of its compactions. Then reply
//	                  compacted
//	fake:context      reply context=<tokens>, one model call whose context is the session's, as its saved prompts have it
//	                  (10000 tokens for each prompt, a /compact leaving 1000 for all before it), reported in each
//	                  flavor's shape (agy: a usage_update and the result's usage; Grok: modelCalls 1 in the result's
//	                  usage), the whole context as input with no cache reads
//	fake:exit         stream a little text, then exit with code 3
//	fake:commands <names>
//	                  advertise these commands instead (available_commands_update), then reply listed
//	fake:version      reply version=<the version this process plays>
//	anything else     reply echo: <text>
//
// Commands: an opened or loaded session advertises its commands right after the answer (available_commands_update), as
// both CLIs do: agy compact, goal, plan and the Skill $helper; Grok compact, always-approve (input on|off) and context,
// which it also lists in initialize's _meta.availableCommands. FAKEACP_NO_COMMANDS=1 advertises none;
// FAKEACP_COMMANDS_DELAY (a duration) advertises that much later.
//
// A prompt that ends normally (end_turn) reports its token usage as the CLI it plays does: agy in the result's usage,
// Grok in the result's _meta.usage and in a _x.ai/session_notification turn_completed before it. Grok announces each
// prompt it runs with _x.ai/queue/changed (runningPromptId, its prompt id prompt-<n>, also in the result's _meta) and
// its end with runningPromptId null; FAKEACP_LATE_QUEUE=1 announces a client's prompt once more after its answer.
//
// session/set_config_option (configId model or reasoning_effort, value {"value": <id>} as Grok 2.0.5 documents it, or a
// plain id) changes the session's model or effort and answers with the complete option list, as Grok does.
// While the file FAKEACP_REFUSE_SWITCH names exists, session/set_model and session/set_config_option are refused once
// the process has run a prompt; while the file FAKEACP_IGNORE_SWITCH names exists, they are answered without changing
// anything.
package main

import (
	"bufio"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"maps"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"loop-now/internal/testutil/fakerelease"
)

func flavor() string {
	if f := os.Getenv("FAKEACP_FLAVOR"); f != "" {
		return f
	}
	if strings.HasPrefix(filepath.Base(os.Args[0]), "agy") {
		return "agy"
	}
	return "grok"
}

func home() string {
	if h := os.Getenv("FAKEACP_HOME"); h != "" {
		return h
	}
	h, _ := os.UserHomeDir()
	return filepath.Join(h, ".fakeacp")
}

func loggedOut() bool {
	_, err := os.Stat(filepath.Join(home(), ".logged-out"))
	return err == nil
}

// agyUnloaded reports whether agy has no model list now ($FAKEACP_HOME/.agy-unloaded).
func agyUnloaded() bool {
	_, err := os.Stat(filepath.Join(home(), ".agy-unloaded"))
	return err == nil
}

// agyRefusal is agy's answer to session/set_model for a model id it does not take: "Unknown model ID: <id>" while it
// has no model list, or what $FAKEACP_HOME/.agy-refused says for the id; empty when it takes the id.
func agyRefusal(id string) string {
	if agyUnloaded() {
		return "Unknown model ID: " + id
	}
	b, err := os.ReadFile(filepath.Join(home(), ".agy-refused"))
	if err != nil {
		return ""
	}
	for line := range strings.Lines(string(b)) {
		refused, msg, _ := strings.Cut(strings.TrimRight(line, "\r\n"), "\t")
		if refused != id {
			continue
		}
		if msg == "" {
			msg = "Unknown model ID: " + id
		}
		return msg
	}
	return ""
}

// released is the version of the release this process was started from, read once (see fakerelease.Version).
var released = fakerelease.Version()

// version is the version it plays: its release's, else agy 1.5.14 or Grok 1.0.88.
func version() string {
	switch {
	case released != "":
		return released
	case flavor() == "agy":
		return "1.5.14"
	}
	return "1.0.88"
}

func main() {
	if f := os.Getenv("FAKEACP_ARGS_FILE"); f != "" {
		env := map[string]string{}
		for _, k := range []string{"HOME", "XAI_API_KEY", "GEMINI_API_KEY", "GROK_HOME", "FAKEACP_PROBE"} {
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
	if len(args) > 0 && (args[0] == "--version" || args[0] == "models") {
		// FAKEACP_SLOW delays these short commands; FAKEACP_HANG=<flavor> makes them hang for that flavor.
		if d, err := time.ParseDuration(os.Getenv("FAKEACP_SLOW")); err == nil {
			time.Sleep(d)
		}
		if os.Getenv("FAKEACP_HANG") == flavor() {
			select {}
		}
		for args[0] == "models" {
			if _, err := os.Stat(filepath.Join(home(), ".models-wait")); err != nil {
				break
			}
			time.Sleep(20 * time.Millisecond)
		}
	}
	switch {
	case len(args) > 0 && args[0] == "--version":
		if flavor() == "agy" {
			fmt.Println(version())
		} else {
			fmt.Println("grok " + version() + " (fake)")
		}
	case len(args) > 0 && args[0] == "models":
		if flavor() == "agy" {
			if loggedOut() {
				fmt.Fprintln(os.Stderr, "Error: not logged in")
				os.Exit(1)
			}
			if agyUnloaded() {
				fmt.Println("Fetching available models...")
				fmt.Fprintln(os.Stderr, `Error: failed to get load code assist response: Post "https://cloudcode.invalid/v1internal:loadCodeAssist": EOF`)
				os.Exit(1)
			}
			list := "fake-high\tFake (High)\nfake-low\tFake (Low)\n"
			if b, err := os.ReadFile(filepath.Join(home(), ".agy-models")); err == nil {
				list = string(b)
			}
			fmt.Print("Fetching available models...\n" + list)
			return
		}
		if loggedOut() {
			fmt.Println("You are not logged in. Run grok login.")
			return
		}
		fmt.Println("You are logged in with grok.com.\n\nDefault model: fake-1\n\nAvailable models:\n  * fake-1 (default)\n  - fake-2")
	case slices.Contains(args, "stdio") || slices.Contains(args, "acp"):
		serve(args)
	default:
		fmt.Fprintln(os.Stderr, "fakeacp: unknown arguments", args)
		os.Exit(2)
	}
}

func newID() string {
	b := make([]byte, 16)
	rand.Read(b)
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:])
}

// mcpServer is an MCP server a session was given.
type mcpServer struct {
	Name    string   `json:"name"`
	Command string   `json:"command"`
	Args    []string `json:"args"`
	Env     []string `json:"env"` // the names of its variables
	vars    []string // the variables, as name=value
}

// call starts the server as the CLI does, calls its tool without arguments and returns the text of the answer (see
// fake:mcp).
func (m mcpServer) call(tool string) string {
	env := os.Environ()
	if flavor() != "agy" {
		env = []string{}
		for _, k := range []string{"HOME", "PATH", "SHELL", "USER"} {
			if v, ok := os.LookupEnv(k); ok {
				env = append(env, k+"="+v)
			}
		}
	}
	cmd := exec.Command(m.Command, m.Args...)
	cmd.Env, cmd.Stderr = append(env, m.vars...), os.Stderr
	in, err := cmd.StdinPipe()
	if err != nil {
		return err.Error()
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return err.Error()
	}
	if err := cmd.Start(); err != nil {
		return err.Error()
	}
	defer cmd.Wait()
	defer in.Close()
	fmt.Fprintf(in, `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"fakeacp","version":"1"}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":%q,"arguments":{}}}
`, tool)
	answers := bufio.NewScanner(out)
	answers.Buffer(nil, 1<<24)
	for answers.Scan() {
		var a struct {
			ID     int `json:"id"`
			Result struct {
				Content []struct {
					Text string `json:"text"`
				} `json:"content"`
			} `json:"result"`
			Error struct {
				Message string `json:"message"`
			} `json:"error"`
		}
		if json.Unmarshal(answers.Bytes(), &a) != nil || a.ID != 2 {
			continue
		}
		text := a.Error.Message
		for _, c := range a.Result.Content {
			text += c.Text
		}
		return text
	}
	return "the MCP server ended without an answer"
}

type session struct {
	ID      string      `json:"id"`
	Cwd     string      `json:"cwd"`
	Prompts []string    `json:"prompts"`
	MCP     []string    `json:"-"`
	Servers []mcpServer `json:"-"`
	Model   string      `json:"-"`
	Effort  string      `json:"-"`
	Mode    string      `json:"-"`
}

// startArg is the value of a start argument (as --model M); empty when it was not given.
func (s *server) startArg(flag string) string {
	if i := slices.Index(s.args, flag); i >= 0 && i+1 < len(s.args) {
		return s.args[i+1]
	}
	return ""
}

// started gives a Grok session the model and effort the process started with.
func (s *server) started(ss *session) {
	if flavor() != "agy" {
		ss.Model, ss.Effort = s.startArg("--model"), s.startArg("--reasoning-effort")
	}
}

// configOptions is the complete option list of a Grok session, as session/set_config_option answers it.
func configOptions(ss *session) []any {
	return []any{
		map[string]any{"id": "model", "name": "Model", "category": "model", "type": "select", "currentValue": ss.Model,
			"options": []any{map[string]any{"value": "fake-1", "name": "Fake 1"}, map[string]any{"value": "fake-2", "name": "Fake 2"}}},
		map[string]any{"id": "reasoning_effort", "name": "Reasoning effort", "category": "thought_level", "type": "select", "currentValue": ss.Effort,
			"options": []any{map[string]any{"value": "low", "name": "Low"}, map[string]any{"value": "high", "name": "High"}}},
	}
}

// refuseSwitch reports whether a switch of model or effort is refused (FAKEACP_REFUSE_SWITCH, once a prompt has run).
func (s *server) refuseSwitch() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.prompted && flagFile("FAKEACP_REFUSE_SWITCH")
}

// flagFile reports whether the file the environment variable names exists.
func flagFile(name string) bool {
	p := os.Getenv(name)
	if p == "" {
		return false
	}
	_, err := os.Stat(p)
	return err == nil
}

func sessionPath(id string) string { return filepath.Join(home(), "sessions", id+".json") }

func (s *session) save() {
	os.MkdirAll(filepath.Dir(sessionPath(s.ID)), 0o700)
	b, _ := json.Marshal(s)
	os.WriteFile(sessionPath(s.ID), b, 0o600)
}

type server struct {
	forms    bool
	args     []string
	out      sync.Mutex
	mu       sync.Mutex
	sessions map[string]*session
	nextReq  int
	waiting  map[string]chan json.RawMessage
	cancels  map[string]chan struct{}
	// running are the background commands still going (tool call id to session id); ended counts, per session, the
	// commands that ended since the agent's last reply began; waking is set while the agent replies on its own.
	running map[string]string
	ended   map[string]int
	waking  map[string]bool
	// then is the command (its duration) a background command's own reply starts, by tool call id; next are those due
	// in the session's next own reply.
	then map[string]string
	next map[string][]string
	// tasks are Grok's background tasks still running, by task id; turns is held, per session, while a prompt (the
	// client's or Grok's own) runs.
	tasks map[string]*grokTask
	turns map[string]*sync.Mutex
	// prompted is set once the process has run a prompt.
	prompted bool
}

type grokTask struct {
	sid, id, command string
	timer            *time.Timer
}

// turnLock is the session's prompt lock.
func (s *server) turnLock(sid string) *sync.Mutex {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.turns[sid] == nil {
		s.turns[sid] = &sync.Mutex{}
	}
	return s.turns[sid]
}

func (s *server) xai(method string, sid string, update map[string]any) {
	s.write(map[string]any{"jsonrpc": "2.0", "method": method, "params": map[string]any{"sessionId": sid, "update": update}})
}

// grokTaskList is the background_tasks list of a session's running tasks.
func (s *server) grokTaskList(sid string, ended *grokTask, exit any) map[string]any {
	s.mu.Lock()
	defer s.mu.Unlock()
	list := []any{}
	for _, t := range s.tasks {
		if t.sid == sid {
			list = append(list, map[string]any{"task_id": t.id, "command": t.command, "description": "Run it", "kind": "bash", "status": "running"})
		}
	}
	if ended != nil {
		list = append(list, map[string]any{"task_id": ended.id, "command": ended.command, "description": "Run it", "kind": "bash", "status": "completed", "exit_code": exit})
	}
	return map[string]any{"sessionUpdate": "background_tasks", "tasks": list}
}

// killSilent reports whether _x.ai/task/kill of the task id goes unanswered (FAKEACP_KILL_SILENT: 1 for every task, or
// the command of the one task).
func (s *server) killSilent(id string) bool {
	silent := os.Getenv("FAKEACP_KILL_SILENT")
	if silent == "1" {
		return true
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	t := s.tasks[id]
	return silent != "" && t != nil && t.command == silent
}

// endGrokTask ends a background task, by its time or killed, and has Grok reply by itself once no prompt runs.
func (s *server) endGrokTask(id string, killed bool) bool {
	s.mu.Lock()
	t := s.tasks[id]
	delete(s.tasks, id)
	s.mu.Unlock()
	if t == nil {
		return false
	}
	t.timer.Stop()
	snapshot := map[string]any{"task_id": t.id, "command": t.command, "output": strings.Repeat("noise\n", 1000) + "finished\n", "exit_code": 0, "signal": nil,
		"completed": true, "kind": "bash", "explicitly_killed": false}
	var exit any = 0
	if killed {
		snapshot["output"], snapshot["exit_code"], snapshot["signal"], snapshot["completed"], snapshot["explicitly_killed"] = "", nil, "SIGKILL", false, true
		exit = nil
	}
	prompt := "task-completed-" + t.id
	announce := func() {
		s.write(map[string]any{"jsonrpc": "2.0", "method": "_x.ai/queue/changed", "params": map[string]any{"sessionId": t.sid, "entries": []any{}, "runningPromptId": prompt}})
	}
	ended := func() {
		s.xai("_x.ai/task_completed", t.sid, map[string]any{"sessionUpdate": "task_completed", "task_snapshot": snapshot})
		s.xai("_x.ai/session_notification", t.sid, s.grokTaskList(t.sid, t, exit))
	}
	lock := s.turnLock(t.sid)
	idle := lock.TryLock()
	if idle {
		// As Grok 1.0.92 does with no prompt running: its own prompt is announced before the task's end.
		announce()
		ended()
	} else {
		ended()
	}
	go func() {
		if !idle {
			lock.Lock()
			announce()
		}
		defer lock.Unlock()
		s.update(t.sid, map[string]any{"sessionUpdate": "agent_message_chunk", "content": map[string]any{"type": "text", "text": "background done"}})
		u := map[string]any{"inputTokens": 700, "outputTokens": 9, "totalTokens": 709, "cachedReadTokens": 500, "cacheCreationTokens": 0, "reasoningTokens": 4, "modelCalls": 1}
		u["modelUsage"] = map[string]any{"fake-1-build": maps.Clone(u)}
		s.xai("_x.ai/session_notification", t.sid, map[string]any{"sessionUpdate": "turn_completed", "prompt_id": prompt, "stop_reason": "end_turn", "usage": u})
		s.write(map[string]any{"jsonrpc": "2.0", "method": "_x.ai/queue/changed", "params": map[string]any{"sessionId": t.sid, "entries": []any{}, "runningPromptId": nil}})
	}()
	return true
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

func (s *server) fail(id json.RawMessage, code int, msg string, data any) {
	e := map[string]any{"code": code, "message": msg}
	if data != nil {
		e["data"] = data
	}
	s.write(map[string]any{"jsonrpc": "2.0", "id": id, "error": e})
}

func (s *server) update(sid string, u map[string]any) {
	s.write(map[string]any{"jsonrpc": "2.0", "method": "session/update", "params": map[string]any{"sessionId": sid, "update": u}})
}

func (s *server) ask(method string, params any) json.RawMessage {
	s.mu.Lock()
	s.nextReq++
	id := fmt.Sprintf("agent-%d", s.nextReq)
	ch := make(chan json.RawMessage, 1)
	s.waiting[id] = ch
	s.mu.Unlock()
	s.write(map[string]any{"jsonrpc": "2.0", "id": id, "method": method, "params": params})
	timeout := 10 * time.Second
	if method == "elicitation/create" {
		timeout = 5 * time.Minute // allow time to exercise the cards by hand
	}
	select {
	case r := <-ch:
		return r
	case <-time.After(timeout):
		return nil
	}
}

// toolEnd is the end of a tool call as agy sends it: the output as rawOutput and as content, a list of ToolCallContent
// (a message chunk's content is a single block).
func toolEnd(tid, status, output string) map[string]any {
	return map[string]any{"sessionUpdate": "tool_call_update", "toolCallId": tid, "status": status, "kind": "execute",
		"rawOutput": map[string]any{"output": output, "exit_code": 0},
		"content":   []any{map[string]any{"type": "content", "content": map[string]any{"type": "text", "text": output}}}}
}

func usage() map[string]any {
	return map[string]any{"sessionUpdate": "usage_update", "used": 100, "size": 1000}
}

// commandEnded reports the end of a background command (unless session/cancel ended it) and wakes the agent, which
// then replies by itself.
func (s *server) commandEnded(sid, tid string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.running[tid]; !ok {
		return
	}
	delete(s.running, tid)
	s.update(sid, toolEnd(tid, "completed", "finished"))
	s.ended[sid]++
	if d, ok := s.then[tid]; ok {
		delete(s.then, tid)
		s.next[sid] = append(s.next[sid], d)
	}
	if !s.waking[sid] {
		s.waking[sid] = true
		go s.wake(sid)
	}
}

// startCommand starts a command as agy's run_command (see fake:background) for the word w; then is the command the
// agent's own reply about its end starts.
func (s *server) startCommand(sid, w, then string) {
	tid := newID()
	input := map[string]any{"CommandLine": "sleep " + w, "WaitMsBeforeAsync": 500}
	if w == "daemon" {
		input["IsDaemon"] = true
	}
	s.update(sid, map[string]any{"sessionUpdate": "tool_call", "toolCallId": tid, "title": input["CommandLine"], "kind": "execute", "status": "in_progress", "rawInput": input})
	if w == "now" {
		s.update(sid, toolEnd(tid, "completed", "done now"))
		return
	}
	if d, err := time.ParseDuration(w); err == nil {
		s.mu.Lock()
		s.running[tid] = sid
		if then != "" {
			s.then[tid] = then
		}
		s.mu.Unlock()
		go func() {
			time.Sleep(d)
			s.commandEnded(sid, tid)
		}()
	}
}

// wake is the agent replying by itself to the commands that ended, one reply after another while more end.
func (s *server) wake(sid string) {
	delay, _ := time.ParseDuration(os.Getenv("FAKEACP_WAKE_DELAY"))
	for {
		time.Sleep(delay)
		s.mu.Lock()
		n := s.ended[sid]
		s.ended[sid] = 0
		if n == 0 {
			s.waking[sid] = false
			s.mu.Unlock()
			return
		}
		next := s.next[sid]
		delete(s.next, sid)
		s.mu.Unlock()
		s.update(sid, map[string]any{"sessionUpdate": "agent_message_chunk", "content": map[string]any{"type": "text", "text": "\n\nreported "}})
		time.Sleep(delay)
		s.update(sid, map[string]any{"sessionUpdate": "agent_message_chunk", "content": map[string]any{"type": "text", "text": fmt.Sprint(n)}})
		for _, w := range next {
			s.startCommand(sid, w, "")
		}
		s.update(sid, usage())
	}
}

func models() map[string]any {
	return map[string]any{"currentModelId": "fake-1", "availableModels": []any{
		map[string]any{"modelId": "fake-1", "name": "Fake One", "_meta": map[string]any{"reasoningEfforts": []any{
			map[string]any{"id": "high", "default": true}, map[string]any{"id": "low", "default": false}}}},
		map[string]any{"modelId": "fake-2", "name": "Fake Two"},
	}}
}

func serve(args []string) {
	s := &server{args: args, sessions: map[string]*session{}, waiting: map[string]chan json.RawMessage{}, cancels: map[string]chan struct{}{},
		running: map[string]string{}, ended: map[string]int{}, waking: map[string]bool{}, then: map[string]string{}, next: map[string][]string{}, tasks: map[string]*grokTask{}, turns: map[string]*sync.Mutex{}}
	sc := bufio.NewScanner(os.Stdin)
	sc.Buffer(make([]byte, 64<<10), 64<<20)
	for sc.Scan() {
		var m struct {
			ID     json.RawMessage `json:"id"`
			Method string          `json:"method"`
			Params json.RawMessage `json:"params"`
			Result json.RawMessage `json:"result"`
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
				ch <- m.Result
			}
			continue
		}
		var p map[string]any
		json.Unmarshal(m.Params, &p)
		if m.ID == nil {
			if m.Method == "session/cancel" {
				sid, _ := p["sessionId"].(string)
				s.mu.Lock()
				if c := s.cancels[sid]; c != nil {
					close(c)
					delete(s.cancels, sid)
				}
				for tid, owner := range s.running {
					if owner == sid {
						delete(s.running, tid)
					}
				}
				s.mu.Unlock()
			}
			continue
		}
		s.request(m.ID, m.Method, p)
	}
}

func (s *server) request(id json.RawMessage, method string, p map[string]any) {
	str := func(k string) string { v, _ := p[k].(string); return v }
	mcpNames := func() []string {
		var out []string
		list, _ := p["mcpServers"].([]any)
		for _, e := range list {
			m, _ := e.(map[string]any)
			n, _ := m["name"].(string)
			out = append(out, n)
		}
		return out
	}
	mcpServers := func() []mcpServer {
		out := []mcpServer{}
		list, _ := p["mcpServers"].([]any)
		for _, e := range list {
			b, _ := json.Marshal(e)
			var in struct {
				Name    string   `json:"name"`
				Command string   `json:"command"`
				Args    []string `json:"args"`
				Env     []struct {
					Name  string `json:"name"`
					Value string `json:"value"`
				} `json:"env"`
			}
			json.Unmarshal(b, &in)
			srv := mcpServer{Name: in.Name, Command: in.Command, Args: in.Args, Env: []string{}}
			for _, v := range in.Env {
				srv.Env = append(srv.Env, v.Name)
				srv.vars = append(srv.vars, v.Name+"="+v.Value)
			}
			out = append(out, srv)
		}
		return out
	}
	switch method {
	case "initialize":
		caps, _ := p["clientCapabilities"].(map[string]any)
		elicitation, _ := caps["elicitation"].(map[string]any)
		_, s.forms = elicitation["form"].(map[string]any)
		res := map[string]any{"protocolVersion": 1, "agentCapabilities": map[string]any{"loadSession": true, "promptCapabilities": map[string]any{"image": true}}}
		if flavor() != "agy" {
			res["_meta"] = map[string]any{"agentVersion": version(), "modelState": models(), "availableCommands": fakeCommands()}
		}
		s.result(id, res)
	case "session/new":
		ss := &session{ID: newID(), Cwd: str("cwd"), MCP: mcpNames(), Servers: mcpServers()}
		s.started(ss)
		s.mu.Lock()
		s.sessions[ss.ID] = ss
		s.mu.Unlock()
		nativeRecord(ss)
		s.result(id, map[string]any{"sessionId": ss.ID, "models": models(), "modes": sessionModes()})
		s.advertiseOpened(ss.ID)
	case "session/load":
		sid := str("sessionId")
		b, err := os.ReadFile(sessionPath(sid))
		ss := &session{ID: sid, Cwd: str("cwd"), MCP: mcpNames(), Servers: mcpServers()}
		if err != nil && flavor() != "agy" {
			s.fail(id, -32603, "Path not found.", map[string]any{"code": "FS_NOT_FOUND"})
			return
		}
		if err == nil {
			json.Unmarshal(b, ss)
			ss.Cwd, ss.MCP = str("cwd"), mcpNames()
			s.started(ss)
			for _, prompt := range ss.Prompts {
				s.update(sid, map[string]any{"sessionUpdate": "user_message_chunk", "content": map[string]any{"type": "text", "text": prompt}})
				s.update(sid, map[string]any{"sessionUpdate": "agent_message_chunk", "content": map[string]any{"type": "text", "text": "earlier answer"}})
			}
		}
		s.mu.Lock()
		s.sessions[sid] = ss
		s.mu.Unlock()
		if os.Getenv("FAKEACP_LOAD_SILENT") == "1" && len(ss.Prompts) > 0 {
			return
		}
		s.result(id, map[string]any{"models": models()})
		s.advertiseOpened(sid)
	case "session/set_mode":
		s.mu.Lock()
		if ss := s.sessions[str("sessionId")]; ss != nil {
			ss.Mode = str("modeId")
		}
		s.mu.Unlock()
		s.result(id, map[string]any{})
	case "session/set_model":
		if msg := agyRefusal(str("modelId")); flavor() == "agy" && msg != "" {
			s.fail(id, -32602, msg, nil)
			return
		}
		if s.refuseSwitch() {
			s.fail(id, -32602, "Invalid params", map[string]any{"modelId": str("modelId")})
			return
		}
		s.mu.Lock()
		if ss := s.sessions[str("sessionId")]; ss != nil && !flagFile("FAKEACP_IGNORE_SWITCH") {
			ss.Model = str("modelId")
		}
		s.mu.Unlock()
		s.result(id, map[string]any{})
	case "session/set_config_option":
		if s.refuseSwitch() {
			s.fail(id, -32602, "Invalid params", map[string]any{"configId": str("configId")})
			return
		}
		value, _ := p["value"].(string)
		if v, ok := p["value"].(map[string]any); ok {
			value, _ = v["value"].(string)
		}
		s.mu.Lock()
		ss := s.sessions[str("sessionId")]
		if ss == nil {
			s.mu.Unlock()
			s.fail(id, -32602, "unknown session", nil)
			return
		}
		if !flagFile("FAKEACP_IGNORE_SWITCH") {
			switch str("configId") {
			case "model":
				ss.Model = value
			case "reasoning_effort":
				ss.Effort = value
			}
		}
		opts := configOptions(ss)
		s.mu.Unlock()
		s.result(id, map[string]any{"configOptions": opts})
	case "_x.ai/task/kill":
		if s.killSilent(str("taskId")) {
			return // no answer, and the task goes on
		}
		sid, task := str("sessionId"), str("taskId")
		s.mu.Lock()
		known := s.sessions[sid] != nil
		s.mu.Unlock()
		if !known {
			s.result(id, map[string]any{"result": nil, "error": "session not found"})
			return
		}
		outcome := "not_found"
		if s.endGrokTask(task, true) {
			outcome = "killed"
		}
		s.result(id, map[string]any{"result": map[string]any{"task_id": task, "outcome": outcome}, "error": nil})
	case "session/prompt":
		s.mu.Lock()
		s.prompted = true
		ss := s.sessions[str("sessionId")]
		cancel := make(chan struct{})
		if ss != nil {
			s.cancels[ss.ID] = cancel
		}
		s.mu.Unlock()
		if ss == nil {
			s.fail(id, -32602, "unknown session", nil)
			return
		}
		nativePrompt(ss, p)
		go s.prompt(id, ss, p, cancel)
	default:
		s.fail(id, -32601, "fakeacp: unknown method "+method, nil)
	}
}

func (s *server) prompt(id json.RawMessage, ss *session, p map[string]any, cancel chan struct{}) {
	text, images := "", 0
	for _, b := range p["prompt"].([]any) {
		m := b.(map[string]any)
		switch m["type"] {
		case "text":
			text += m["text"].(string)
		case "image":
			images++
		}
	}
	if loggedOut() {
		s.fail(id, -32000, "Authentication required", nil)
		return
	}
	lock := s.turnLock(ss.ID)
	lock.Lock()
	defer lock.Unlock()
	prior := len(ss.Prompts)
	promptID := fmt.Sprintf("prompt-%d", prior+1)
	if flavor() != "agy" {
		queue := func(running any) {
			s.write(map[string]any{"jsonrpc": "2.0", "method": "_x.ai/queue/changed", "params": map[string]any{"sessionId": ss.ID, "entries": []any{}, "runningPromptId": running}})
		}
		queue(promptID)
		defer func() {
			queue(nil)
			if os.Getenv("FAKEACP_LATE_QUEUE") == "1" {
				go func() {
					time.Sleep(100 * time.Millisecond)
					queue(promptID)
				}()
			}
		}()
	}
	ss.Prompts = append(ss.Prompts, text)
	ss.save()
	reply := func(t string) {
		half := len(t) / 2
		for _, part := range []string{t[:half], t[half:]} {
			if part != "" {
				s.update(ss.ID, map[string]any{"sessionUpdate": "agent_message_chunk", "content": map[string]any{"type": "text", "text": part}})
			}
		}
	}
	stop := func(reason string) { s.result(id, map[string]any{"stopReason": reason}) }
	// A prompt that ends normally reports its usage as the real CLIs do (see promptUsage).
	ended := func() { s.result(id, s.promptUsage(ss.ID, promptID)) }
	cmd, arg := "", ""
	if i := strings.Index(text, "fake:"); i >= 0 {
		w := strings.Fields(text[i:])
		cmd = w[0]
		if len(w) > 1 {
			arg = strings.Join(w[1:], " ")
		}
	}
	switch cmd {
	case "fake:history":
		reply(fmt.Sprintf("history=%d", prior))
	case "fake:version":
		reply("version=" + version())
	case "fake:config":
		s.mu.Lock()
		b, _ := json.Marshal(map[string]any{"cwd": ss.Cwd, "mcp": ss.MCP, "mcpServers": ss.Servers, "model": ss.Model, "effort": ss.Effort, "args": s.args, "mode": ss.Mode})
		s.mu.Unlock()
		reply(string(b))
	case "fake:env":
		env := map[string]string{}
		for _, k := range []string{"HOME", "XAI_API_KEY", "GEMINI_API_KEY"} {
			if v, ok := os.LookupEnv(k); ok {
				env[k] = v
			}
		}
		b, _ := json.Marshal(env)
		reply(string(b))
	case "fake:images":
		reply(fmt.Sprintf("images=%d", images))
	case "fake:tool", "fake:toolfail":
		tid := newID()
		s.update(ss.ID, map[string]any{"sessionUpdate": "tool_call", "toolCallId": tid, "title": "Run " + arg, "kind": "execute", "status": "in_progress", "rawInput": map[string]any{"command": arg}})
		status := "completed"
		if cmd == "fake:toolfail" {
			status = "failed"
		}
		s.update(ss.ID, toolEnd(tid, status, "ran "+arg))
		reply("ran")
	case "fake:calls":
		calls := func(used int) {
			s.update(ss.ID, map[string]any{"sessionUpdate": "usage_update", "used": used, "size": 1048576})
		}
		time.Sleep(40 * time.Millisecond)
		s.update(ss.ID, map[string]any{"sessionUpdate": "agent_thought_chunk", "content": map[string]any{"type": "text", "text": "thinking"}})
		tid := newID()
		s.update(ss.ID, map[string]any{"sessionUpdate": "tool_call", "toolCallId": tid, "title": "Run true", "kind": "execute", "status": "in_progress", "rawInput": map[string]any{"command": "true"}})
		time.Sleep(80 * time.Millisecond)
		calls(12000)
		time.Sleep(60 * time.Millisecond)
		s.update(ss.ID, toolEnd(tid, "completed", "ran true"))
		time.Sleep(40 * time.Millisecond)
		s.update(ss.ID, map[string]any{"sessionUpdate": "agent_message_chunk", "content": map[string]any{"type": "text", "text": "call"}})
		time.Sleep(80 * time.Millisecond)
		s.update(ss.ID, map[string]any{"sessionUpdate": "agent_message_chunk", "content": map[string]any{"type": "text", "text": "ed"}})
		calls(12500)
		s.result(id, map[string]any{"stopReason": "end_turn", "usage": map[string]any{"inputTokens": 900, "outputTokens": 80, "cachedReadTokens": 23000,
			"cachedWriteTokens": 0, "totalTokens": 23980}})
		return
	case "fake:multicall":
		s.update(ss.ID, map[string]any{"sessionUpdate": "agent_message_chunk", "content": map[string]any{"type": "text", "text": ""}})
		reply("called")
		u := map[string]any{"inputTokens": 3000, "outputTokens": 90, "totalTokens": 3090, "cachedReadTokens": 1200, "cacheCreationTokens": 0, "modelCalls": 3}
		s.result(id, map[string]any{"stopReason": "end_turn", "_meta": map[string]any{"usage": u, "promptId": promptID}})
		return
	case "fake:partialusage":
		reply("partial")
		s.update(ss.ID, map[string]any{"sessionUpdate": "usage_update", "used": 1022, "size": 1048576})
		s.result(id, map[string]any{"stopReason": "end_turn", "usage": map[string]any{"inputTokens": 999, "outputTokens": 23}})
		return
	case "fake:texttool":
		reply("Let me run it.")
		tid := newID()
		s.update(ss.ID, map[string]any{"sessionUpdate": "tool_call", "toolCallId": tid, "title": "Run true", "kind": "execute", "status": "in_progress", "rawInput": map[string]any{"command": "true"}})
		s.update(ss.ID, toolEnd(tid, "completed", "ran true"))
		reply("ran")
	case "fake:toolopen":
		s.update(ss.ID, map[string]any{"sessionUpdate": "tool_call", "toolCallId": newID(), "title": "Run " + arg, "kind": "execute", "status": "in_progress", "rawInput": map[string]any{"command": arg}})
		reply("ran")
	case "fake:background":
		for _, w := range strings.Fields(arg) {
			w, then, _ := strings.Cut(w, "+")
			s.startCommand(ss.ID, w, then)
		}
		reply("backgrounded")
		s.update(ss.ID, usage())
	case "fake:losetasks":
		s.mu.Lock()
		for id, t := range s.tasks {
			t.timer.Stop()
			delete(s.tasks, id)
		}
		s.mu.Unlock()
		reply("lost")
	case "fake:bgtask":
		durText, command, _ := strings.Cut(arg, " ")
		dur, _ := time.ParseDuration(durText)
		tid, task := newID(), newID()
		s.update(ss.ID, map[string]any{"sessionUpdate": "tool_call", "toolCallId": tid, "title": "Run " + command, "kind": "execute", "status": "pending",
			"rawInput": map[string]any{"command": command, "description": "Run it", "timeout": 0, "background": true}})
		s.update(ss.ID, map[string]any{"sessionUpdate": "tool_call_update", "toolCallId": tid, "status": "completed", "rawOutput": "[bg] " + command + " (" + task + ")"})
		t := &grokTask{sid: ss.ID, id: task, command: command}
		s.mu.Lock()
		s.tasks[task] = t
		s.mu.Unlock()
		t.timer = time.AfterFunc(dur, func() { s.endGrokTask(task, false) })
		s.xai("_x.ai/task_backgrounded", ss.ID, map[string]any{"sessionUpdate": "task_backgrounded", "tool_call_id": tid, "task_id": task, "command": command,
			"cwd": ss.Cwd, "output_file": filepath.Join(home(), task+".log"), "description": "Run it"})
		s.xai("_x.ai/session_notification", ss.ID, s.grokTaskList(ss.ID, nil, nil))
		reply("started")
	case "fake:elicit":
		if !s.forms {
			reply("missing elicitation.form")
			break
		}
		r := s.ask("elicitation/create", fakeForm(ss.ID, arg))
		s.update(ss.ID, map[string]any{"sessionUpdate": "agent_message_chunk", "content": map[string]any{"type": "text", "text": string(r)}})
		if string(r) == `{"action":"cancel"}` {
			stop("cancelled")
			return
		}
	case "fake:permission":
		r := s.ask("session/request_permission", map[string]any{"sessionId": ss.ID, "toolCall": map[string]any{"toolCallId": newID(),
			"title": "Run make deploy", "kind": "execute", "rawInput": map[string]any{"command": "make deploy"}},
			"options": []any{map[string]any{"optionId": "no", "name": "Reject", "kind": "reject_once"}, map[string]any{"optionId": "yes", "name": "Allow", "kind": "allow_once"}}})
		var out struct {
			Outcome struct {
				OptionID string `json:"optionId"`
			} `json:"outcome"`
		}
		json.Unmarshal(r, &out)
		reply("permission=" + out.Outcome.OptionID)
	case "fake:askbrowser", "fake:askdrawing":
		tool, server := strings.TrimSpace(arg), "loop-now-browser"
		if cmd == "fake:askdrawing" {
			server = "loop-now-drawings"
		}
		call := map[string]any{"toolCallId": newID(), "title": server + "__" + tool, "kind": "other", "rawInput": map[string]any{"url": "https://example.com/"}}
		if flavor() == "agy" {
			call["name"], call["title"] = "mcp_"+server+"_"+tool, "Run mcp_"+server+"_"+tool
		}
		r := s.ask("session/request_permission", map[string]any{"sessionId": ss.ID, "toolCall": call,
			"options": []any{map[string]any{"optionId": "no", "name": "Reject", "kind": "reject_once"}, map[string]any{"optionId": "yes", "name": "Allow", "kind": "allow_once"}}})
		var out struct {
			Outcome struct {
				OptionID string `json:"optionId"`
			} `json:"outcome"`
		}
		json.Unmarshal(r, &out)
		reply("permission=" + out.Outcome.OptionID)
	case "fake:mcp":
		name, tool, _ := strings.Cut(arg, " ")
		i := slices.IndexFunc(ss.Servers, func(m mcpServer) bool { return m.Name == name })
		if i < 0 {
			reply("no MCP server " + name)
			break
		}
		tid := newID()
		call := map[string]any{"sessionUpdate": "tool_call", "toolCallId": tid, "title": "use_tool",
			"rawInput": map[string]any{"tool_name": name + "__" + tool, "tool_input": map[string]any{}}}
		if flavor() == "agy" {
			call = map[string]any{"sessionUpdate": "tool_call", "toolCallId": tid, "title": "Run mcp_" + name + "_" + tool, "kind": "other",
				"status": "in_progress", "rawInput": map[string]any{}}
		}
		s.update(ss.ID, call)
		text := ss.Servers[i].call(tool)
		s.update(ss.ID, map[string]any{"sessionUpdate": "tool_call_update", "toolCallId": tid, "kind": "other", "status": "completed"})
		reply(text)
	case "fake:sleep":
		var d time.Duration
		if f := strings.Fields(arg); len(f) > 0 {
			d, _ = time.ParseDuration(f[0])
		}
		select {
		case <-cancel:
			stop("cancelled")
			return
		case <-time.After(d):
		}
		reply("slept")
	case "fake:slow", "fake:noack":
		tick := time.NewTicker(50 * time.Millisecond)
		defer tick.Stop()
		deadline := time.After(30 * time.Second)
		for {
			select {
			case <-cancel:
				if cmd == "fake:slow" {
					stop("cancelled")
					return
				}
				cancel = nil
			case <-tick.C:
				reply(".")
			case <-deadline:
				stop("end_turn")
				return
			}
		}
	case "fake:refusal":
		stop("refusal")
		return
	case "fake:cancelled":
		stop("cancelled")
		return
	case "fake:limit":
		stop(arg)
		return
	case "fake:omit-reason":
		s.result(id, map[string]any{})
		return
	case "fake:autocompact":
		if flavor() != "agy" {
			for _, sid := range []string{"subagent-" + ss.ID, ss.ID} {
				s.xai("_x.ai/session_notification", sid, map[string]any{"sessionUpdate": "auto_compact_started", "tokens_used": 170000, "context_window": 200000, "percentage": 85})
				s.xai("_x.ai/session_notification", sid, map[string]any{"sessionUpdate": "auto_compact_completed", "tokens_before": 170000, "tokens_after": 21000,
					"summary_preview": "the work so far", "compaction_recorded": true})
			}
		}
		reply("compacted")
	case "fake:commands":
		var list []any
		for _, name := range strings.Fields(arg) {
			list = append(list, map[string]any{"name": name, "description": "The " + name + " command"})
		}
		s.advertise(ss.ID, list)
		reply("listed")
	case "fake:exit":
		reply("partial")
		time.Sleep(50 * time.Millisecond)
		os.Exit(3)
	case "fake:context":
		tokens := ss.context()
		reply(fmt.Sprintf("context=%d", tokens))
		s.result(id, s.contextUsage(ss.ID, promptID, tokens))
		return
	default:
		reply("echo: " + text)
	}
	ended()
}

// context is the context of the session's next model call (fake:context), from its saved prompts: 10000 tokens for each,
// a /compact leaving 1000 for all before it (one with a fake: word does what that says instead).
func (ss *session) context() int {
	n, base := 0, 0
	for _, p := range ss.Prompts {
		if strings.HasPrefix(strings.TrimSpace(p), "/compact") && !strings.Contains(p, "fake:") {
			n, base = 0, 1000
			continue
		}
		n++
	}
	return base + 10000*n
}

// contextUsage is the result of a prompt whose one model call used tokens of context (fake:context), in the shapes of
// promptUsage: the whole context as input, no cache reads.
func (s *server) contextUsage(sid, promptID string, tokens int) map[string]any {
	if flavor() == "agy" {
		s.update(sid, map[string]any{"sessionUpdate": "usage_update", "used": tokens, "size": 1048576})
		return map[string]any{"stopReason": "end_turn", "usage": map[string]any{"inputTokens": tokens, "outputTokens": 5, "cachedReadTokens": 0,
			"cachedWriteTokens": 0, "thoughtTokens": 0, "totalTokens": tokens + 5}}
	}
	u := map[string]any{"inputTokens": tokens, "outputTokens": 5, "totalTokens": tokens + 5, "cachedReadTokens": 0, "cacheCreationTokens": 0,
		"reasoningTokens": 0, "modelCalls": 1}
	u["modelUsage"] = map[string]any{"fake-1-build": maps.Clone(u)}
	s.write(map[string]any{"jsonrpc": "2.0", "method": "_x.ai/session_notification", "params": map[string]any{"sessionId": sid,
		"update": map[string]any{"sessionUpdate": "turn_completed", "prompt_id": promptID, "usage": u}}})
	return map[string]any{"stopReason": "end_turn", "_meta": map[string]any{"usage": u, "totalTokens": tokens + 5, "modelId": "fake-1", "inputTokens": tokens,
		"promptId": promptID, "outputTokens": 5}}
}

// promptUsage is the result of a prompt that ends normally, with its token usage as the real CLIs report it (numbers
// made up): agy 1.5.14 in the result's usage (input leaves out cache reads; output includes thoughts), after a
// usage_update; Grok 1.0.92 in its _meta.usage (input includes cache reads; output includes reasoning), with flat
// copies in _meta and the same usage in its own turn_completed notification first.
func (s *server) promptUsage(sid, promptID string) map[string]any {
	if flavor() == "agy" {
		s.update(sid, usage())
		return map[string]any{"stopReason": "end_turn", "usage": map[string]any{"inputTokens": 1200, "outputTokens": 30, "cachedReadTokens": 800,
			"cachedWriteTokens": 0, "thoughtTokens": 12, "totalTokens": 2030}}
	}
	u := map[string]any{"inputTokens": 1931, "outputTokens": 31, "totalTokens": 1962, "cachedReadTokens": 217, "cacheCreationTokens": 0,
		"reasoningTokens": 30, "modelCalls": 1, "apiDurationMs": 3111, "costUsdTicks": 355600000}
	u["modelUsage"] = map[string]any{"fake-1-build": maps.Clone(u)}
	s.write(map[string]any{"jsonrpc": "2.0", "method": "_x.ai/session_notification", "params": map[string]any{"sessionId": sid,
		"update": map[string]any{"sessionUpdate": "turn_completed", "prompt_id": promptID, "usage": u}}})
	return map[string]any{"stopReason": "end_turn", "_meta": map[string]any{"usage": u, "totalTokens": 1962, "modelId": "fake-1", "inputTokens": 1931, "promptId": promptID,
		"outputTokens": 31}}
}

// nativeRecord leaves the records the real CLI keeps for a new session under FAKEACP_NATIVE_HOME (see the package
// comment).
func nativeRecord(ss *session) {
	root := os.Getenv("FAKEACP_NATIVE_HOME")
	if root == "" {
		return
	}
	if flavor() == "agy" {
		dir := filepath.Join(root, ".gemini", "antigravity-cli")
		_ = os.MkdirAll(filepath.Join(dir, "conversations"), 0o700)
		_ = os.MkdirAll(filepath.Join(dir, "brain", ss.ID), 0o700)
		for _, f := range []string{filepath.Join(dir, "conversations", ss.ID+".db"), filepath.Join(dir, "conversations", ss.ID+".db-wal"), filepath.Join(dir, "brain", ss.ID, "notes.md")} {
			_ = os.WriteFile(f, []byte("record"), 0o600)
		}
		return
	}
	dir := filepath.Join(root, ".grok", "sessions", url.PathEscape(ss.Cwd), ss.ID)
	_ = os.MkdirAll(dir, 0o700)
	_ = os.WriteFile(filepath.Join(dir, "chat_history.jsonl"), []byte("record"), 0o600)
}

// nativePrompt appends a prompt to Grok's prompt history of the session's folder under FAKEACP_NATIVE_HOME, as the real
// one does.
func nativePrompt(ss *session, p map[string]any) {
	root := os.Getenv("FAKEACP_NATIVE_HOME")
	if root == "" || flavor() == "agy" {
		return
	}
	dir := filepath.Join(root, ".grok", "sessions", url.PathEscape(ss.Cwd))
	_ = os.MkdirAll(dir, 0o700)
	b, _ := json.Marshal(map[string]any{"sessionId": ss.ID, "prompt": p["prompt"]})
	if f, err := os.OpenFile(filepath.Join(dir, "prompt_history.jsonl"), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600); err == nil {
		f.Write(append(b, '\n'))
		f.Close()
	}
}

// sessionModes are the session modes a new session offers, as the real agents do: agy's default, accept-edits, auto and
// plan (agy 1.5.14); Grok lists none (1.0.92).
func sessionModes() any {
	if flavor() != "agy" {
		return nil
	}
	var modes []any
	for _, id := range []string{"default", "accept-edits", "auto", "plan"} {
		modes = append(modes, map[string]any{"id": id, "name": id})
	}
	return map[string]any{"currentModeId": "default", "availableModes": modes}
}

// fakeCommands are the commands the flavor advertises (none with FAKEACP_NO_COMMANDS=1).
func fakeCommands() []any {
	if os.Getenv("FAKEACP_NO_COMMANDS") == "1" {
		return []any{}
	}
	if flavor() == "agy" {
		return []any{
			map[string]any{"name": "goal", "description": "Run until the specified goal is completely finished."},
			map[string]any{"name": "compact", "description": "Compact the conversation now."},
			map[string]any{"name": "plan", "description": "Plan carefully before executing a task."},
			map[string]any{"name": "$helper", "description": "A helper skill."},
		}
	}
	return []any{
		map[string]any{"name": "compact", "description": "Compress conversation history to save context window", "input": nil},
		map[string]any{"name": "always-approve", "description": "Toggle always-approve mode", "input": map[string]any{"hint": "on|off"}},
		map[string]any{"name": "context", "description": "Show context window usage and session stats", "input": nil},
	}
}

// advertise sends the session's commands (available_commands_update).
func (s *server) advertise(sessionID string, commands []any) {
	if commands == nil {
		commands = []any{}
	}
	s.update(sessionID, map[string]any{"sessionUpdate": "available_commands_update", "availableCommands": commands})
}

// advertiseOpened advertises the commands of a session that just opened, FAKEACP_COMMANDS_DELAY later.
func (s *server) advertiseOpened(sessionID string) {
	if d, err := time.ParseDuration(os.Getenv("FAKEACP_COMMANDS_DELAY")); err == nil && d > 0 {
		time.AfterFunc(d, func() { s.advertise(sessionID, fakeCommands()) })
		return
	}
	s.advertise(sessionID, fakeCommands())
}

// fakeForm follows the form agy sends during session/prompt, including the optional free-text companions.
func fakeForm(session, arg string) map[string]any {
	single := map[string]any{"type": "string", "title": "Which scope should we use?", "oneOf": []map[string]string{
		{"const": "opt_0", "title": "(Recommended) Tests only"}, {"const": "opt_1", "title": "Tests and application code"}, {"const": "opt_2", "title": "Documentation only"},
	}}
	multiple := map[string]any{"type": "array", "title": "Which checks should we run?", "items": map[string]any{"anyOf": []map[string]string{
		{"const": "a", "title": "Unit tests"}, {"const": "b", "title": "Integration tests"}, {"const": "c", "title": "Lint"},
	}}}
	other := func(field map[string]any) map[string]any {
		return map[string]any{"type": "string", "title": "Other", "description": "Optional free-form answer to: " + field["title"].(string)}
	}
	props := map[string]any{"q1": single, "q1_other": other(single)}
	mode := "form"
	arg, _, _ = strings.Cut(arg, " ")
	switch arg {
	case "multi":
		props = map[string]any{"q1": multiple, "q1_other": other(multiple)}
	case "both":
		props["q2"], props["q2_other"] = multiple, other(multiple)
	case "text":
		props = map[string]any{"q1": map[string]any{"type": "string", "title": "What should we call it?"}}
	case "url":
		mode = "url"
	}
	return map[string]any{"sessionId": session, "toolCallId": newID(), "mode": mode, "message": "The agent has a question.",
		"requestedSchema": map[string]any{"type": "object", "properties": props, "required": []string{"q1"}}}
}
