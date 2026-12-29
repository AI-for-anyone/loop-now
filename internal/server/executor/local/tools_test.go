package local

import (
	"net/http"
	"net/http/httptest"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/agentconfig"
	"loop-now/internal/server/agentruntime"
	"loop-now/internal/server/executor"
	"loop-now/internal/testutil/fakeacpbin"
	"loop-now/internal/testutil/testenv"
)

// realLoopctl builds loopctl and returns the folder it is in.
func realLoopctl(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	cmd := exec.Command("go", "build", "-buildvcs=false", "-o", testenv.Exe(filepath.Join(dir, "loopctl")), "./cmd/loopctl")
	cmd.Dir = testenv.RepoRoot()
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("build loopctl: %v\n%s", err, out)
	}
	return dir
}

// Loop Now's tools act as the Agent in an ACP session, whichever way the CLI starts the session's MCP servers and names a
// call (see fakeacp's fake:mcp): each call reaches the Agent API with the token of the process that runs now, in a new
// session and in one loaded after a restart, and is found among the reply's open tool calls, for the run record. Only
// Grok, which keeps its own environment from the servers, is given the Agent's identity with the session: another agent
// may keep what it is given (agy 1.5.20 writes it into its conversation database).
func TestACPToolServersActAsTheAgent(t *testing.T) {
	bin := realLoopctl(t)
	command := uuid.Must(uuid.NewV7())
	agentruntime.SetLocalCommands([]agentruntime.Runtime{agentruntime.LocalCommandRuntime(command, "My Agent",
		agentruntime.LocalCommand{Command: fakeacpbin.Path(t), Args: []string{"acp"}})})
	t.Cleanup(func() { agentruntime.SetLocalCommands(nil) })
	for _, c := range []struct {
		name, flavor, given string
		fn                  func(s *agentconfig.Snapshot)
	}{
		{"grok", "grok", "LOOPCTL_AGENT_TOKEN LOOPCTL_AGENT_URL", nil},
		{"agy", "agy", "", nil},
		{"a local command", "agy", "", func(s *agentconfig.Snapshot) {
			s.Provider, s.ModelID = agentruntime.LocalCommandRuntimeID(command), "default"
		}},
	} {
		t.Run(c.name, func(t *testing.T) {
			var h *acpHarness
			var id uuid.UUID
			// open is the reply's one open call of a tool; the CLI has said that it calls it before it does.
			open := func(path string) (call string) {
				for range 200 {
					if path == "/agent/v1/browser/actions" {
						if c, ok := h.e.BrowserCaller(id); ok {
							call = c.OpenToolCall("tabs_list")
						}
					} else if c, ok := h.e.DrawingCaller(id); ok {
						call = c.OpenToolCall("list_drawings")
					}
					if call != "" {
						break
					}
					time.Sleep(10 * time.Millisecond)
				}
				return call
			}
			var mu sync.Mutex
			var calls []string
			api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if open(r.URL.Path) == "" {
					t.Errorf("%s: which tool call it is, is not known", r.URL.Path)
				}
				mu.Lock()
				calls = append(calls, r.URL.Path+" "+r.Header.Get("Authorization"))
				mu.Unlock()
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"content":[{"type":"text","text":"done"}],"isError":false}`))
			}))
			defer api.Close()
			tokens := &fakeTokens{issued: map[uuid.UUID]string{}, revoked: map[uuid.UUID]bool{}}
			h = newACPHarness(t, c.flavor, func(o *Options) {
				o.LoopctlBinDir, o.Tokens, o.AgentURL = bin, tokens, api.URL+"/agent/v1"
			})
			id = h.acpAgent(func(s *agentconfig.Snapshot) {
				ofProject(s)
				s.ChromeAccess, s.PermissionMode = true, executor.ModeSupervised
				if c.fn != nil {
					c.fn(s)
				}
			})
			check := func(session string) {
				t.Helper()
				for _, call := range [][3]string{
					{"loop-now-browser", "tabs_list", "/agent/v1/browser/actions"},
					{"loop-now-drawings", "list_drawings", "/agent/v1/drawings/actions"},
				} {
					mu.Lock()
					calls = nil
					mu.Unlock()
					res, _ := h.exec(id, "fake:mcp "+call[0]+" "+call[1])
					live := tokens.live()
					mu.Lock()
					if len(live) != 1 || !slices.Equal(calls, []string{call[2] + " Bearer " + live[0]}) || !strings.HasSuffix(res.Text, "done") {
						t.Errorf("%s: %s of %s answered %q, the Agent API got %d calls", session, call[1], call[0], res.Text, len(calls))
					}
					mu.Unlock()
				}
				for _, srv := range h.sessionConfig(id).MCPServers {
					slices.Sort(srv.Env)
					if got := strings.Join(srv.Env, " "); got != c.given {
						t.Errorf("%s: %s is given %q with the session, want %q", session, srv.Name, got, c.given)
					}
				}
			}
			check("a new session")
			h.src.update(id, func(s *agentconfig.Snapshot) { s.ConfigVersion++; s.RestartVersion = s.ConfigVersion })
			check("a loaded session")
			if n := len(h.starts()); n != 2 {
				t.Fatalf("%d starts", n)
			}
		})
	}
}
