package runtimes_test

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"loop-now/internal/server/acpcli"
	"loop-now/internal/server/agentruntime"
	"loop-now/internal/server/claudecli"
	"loop-now/internal/server/codexcli"
	"loop-now/internal/server/runtimes"
	"loop-now/internal/testutil/fakeclaudebin"
	"loop-now/internal/testutil/fakecodexbin"
	"loop-now/internal/testutil/fakepibin"
)

// Pi: found on the login shell's PATH like the other CLIs, its version from pi --version (older than the minimum is
// version_unsupported), and its login from the last read of its model list (unknown before one).
func TestPiStatus(t *testing.T) {
	bin := fakepibin.Path(t)
	env := func(_ context.Context, foundIn string) []string {
		return []string{"HOME=" + t.TempDir(), "PATH=/usr/bin:/bin:" + foundIn}
	}
	login := ""
	c := &runtimes.Checker{PiBin: bin, PiEnv: env, PiLogin: func() string { return login }}
	pi := c.List(context.Background(), true)[0]
	if pi.ID != "pi" || !pi.Available || *pi.Version != "1.5.1" || *pi.BinaryPath != bin || pi.Login == nil || pi.Login.State != "unknown" || pi.UnavailableReason != nil {
		t.Fatalf("pi: %+v %+v", pi, pi.Login)
	}
	login = acpcli.LoggedIn
	if got := c.List(context.Background(), true)[0].Login.State; got != "logged_in" {
		t.Fatalf("logged in: %s", got)
	}
	login = acpcli.LoggedOut
	if got := c.List(context.Background(), true)[0].Login.State; got != "logged_out" {
		t.Fatalf("logged out: %s", got)
	}
	old := &runtimes.Checker{PiBin: bin, PiEnv: func(ctx context.Context, foundIn string) []string {
		return append(env(ctx, foundIn), "FAKEPI_VERSION=1.3.0")
	}}
	if pi := old.List(context.Background(), true)[0]; pi.Available || *pi.UnavailableReason != "version_unsupported" || *pi.Version != "1.3.0" || pi.Login != nil {
		t.Fatalf("old pi: %+v", pi)
	}
	dir := t.TempDir()
	if err := os.Symlink(bin, filepath.Join(dir, "pi")); err != nil {
		t.Fatal(err)
	}
	found := &runtimes.Checker{UserPath: func(context.Context) []string { return []string{t.TempDir(), dir} }, PiEnv: env}
	if pi := found.List(context.Background(), true)[0]; !pi.Available || pi.BinaryPath == nil {
		t.Fatalf("pi on the login shell's PATH: %+v", pi)
	}
	missing := &runtimes.Checker{UserPath: func(context.Context) []string { return []string{t.TempDir()} }, PiEnv: env}
	if pi := missing.List(context.Background(), true)[0]; pi.Available || *pi.UnavailableReason != "not_found" || pi.BinaryPath != nil {
		t.Fatalf("pi not found: %+v", pi)
	}
}

// TestChecker: pi is not found without a pi on the login shell's PATH; claude-code reports claude's path, version and login state (only whether it is
// logged in, the method and the subscription type, no email or organization); results are cached and refresh checks
// again; when claude cannot be found, the reason is not_found and login is null.
func TestChecker(t *testing.T) {
	home := t.TempDir()
	now := time.Now()
	helperEnv := func(_ context.Context, home string) []string {
		return claudecli.Env(claudecli.EnvOptions{Home: home, User: "tester", Path: []string{"/usr/bin", "/bin"}})
	}
	c := &runtimes.Checker{ClaudeBin: fakeclaudebin.Path(t), RealHome: func() (string, error) { return home, nil },
		ExecBasePath: "/usr/bin:/bin", HelperEnv: helperEnv, Now: func() time.Time { return now }}
	list := c.List(context.Background(), false)
	if len(list) != len(agentruntime.All()) || list[0].ID != "pi" || list[0].Available || *list[0].UnavailableReason != "not_found" || list[0].Login != nil {
		t.Fatalf("pi: %+v", list)
	}
	cc := list[1]
	if cc.ID != "claude-code" || !cc.Available || *cc.Version != "9.9.9" || *cc.BinaryPath != c.ClaudeBin || cc.Login == nil || cc.Login.State != "logged_in" ||
		*cc.Login.AuthMethod != "claude.ai" || *cc.Login.SubscriptionType != "max" || cc.UnavailableReason != nil {
		t.Fatalf("claude-code: %+v %+v", cc, cc.Login)
	}
	b, _ := json.Marshal(list)
	for _, secret := range []string{"private@example.com", "Private Org", "org-private-id"} {
		if strings.Contains(string(b), secret) {
			t.Fatalf("%q should not be returned", secret)
		}
	}
	_ = os.WriteFile(filepath.Join(home, ".fakeclaude-logged-out"), nil, 0o600)
	if got := c.List(context.Background(), false)[1].Login.State; got != "logged_in" {
		t.Fatalf("within the cache lifetime the cached result should be used: %s", got)
	}
	if got := c.List(context.Background(), true)[1].Login.State; got != "logged_out" {
		t.Fatalf("refresh should check again: %s", got)
	}
	// When the helper environment has no USER, claude answers not logged in (exiting with 1): that is logged_out, not
	// unknown.
	noUser := &runtimes.Checker{ClaudeBin: c.ClaudeBin, RealHome: func() (string, error) { return t.TempDir(), nil }, ExecBasePath: "/usr/bin:/bin"}
	if got := noUser.List(context.Background(), true)[1].Login; got == nil || got.State != "logged_out" {
		t.Fatalf("not logged in should be logged_out: %+v", got)
	}
	missing := &runtimes.Checker{UserPath: func(context.Context) []string { return []string{t.TempDir()} },
		RealHome: func() (string, error) { return home, nil }}
	if cc := missing.List(context.Background(), true)[1]; cc.Available || cc.UnavailableReason == nil || *cc.UnavailableReason != "not_found" || cc.Login != nil || cc.BinaryPath != nil {
		t.Fatalf("claude not found: %+v", cc)
	}
}

// Codex: its path, version and login method from codex login status (logged in, logged out, or unknown when the answer
// is not recognized or codex cannot run it); one older than the version tested is version_unsupported with its version
// shown and no login; one that is not found is not_found.
func TestCodexStatus(t *testing.T) {
	codexHome := t.TempDir()
	env := func(context.Context) []string {
		return codexcli.Env(codexcli.EnvOptions{Home: t.TempDir(), CodexHome: codexHome, Path: []string{"/usr/bin", "/bin"}})
	}
	c := &runtimes.Checker{CodexBin: fakecodexbin.Path(t), CodexEnv: env,
		RealHome: func() (string, error) { return t.TempDir(), nil }}
	cx := c.List(context.Background(), true)[2]
	if cx.ID != "codex" || !cx.Available || *cx.Version != "0.167.0" || *cx.BinaryPath != c.CodexBin || cx.UnavailableReason != nil ||
		cx.Login == nil || cx.Login.State != "logged_in" || *cx.Login.AuthMethod != "chatgpt" || cx.Login.SubscriptionType != nil {
		t.Fatalf("codex: %+v %+v", cx, cx.Login)
	}
	// The model list failing does not change the login state: it comes from codex login status.
	_ = os.WriteFile(filepath.Join(codexHome, ".fakecodex-models-fail"), nil, 0o600)
	if got := c.List(context.Background(), true)[2].Login; got.State != "logged_in" {
		t.Fatalf("logged in while the model list fails: %+v", got)
	}
	_ = os.WriteFile(filepath.Join(codexHome, ".fakecodex-logged-out"), nil, 0o600)
	if got := c.List(context.Background(), true)[2].Login; got.State != "logged_out" || got.AuthMethod != nil {
		t.Fatalf("logged out: %+v", got)
	}
	_ = os.Remove(filepath.Join(codexHome, ".fakecodex-logged-out"))
	// An answer login status does not recognize cannot tell.
	_ = os.WriteFile(filepath.Join(codexHome, ".fakecodex-login-unclear"), nil, 0o600)
	if cx := c.List(context.Background(), true)[2]; !cx.Available || cx.Login == nil || cx.Login.State != "unknown" {
		t.Fatalf("cannot tell: %+v %+v", cx, cx.Login)
	}
	// Codex refuses to run with CODEX_HOME at a folder that does not exist (a computer where it never ran, unless the
	// executor creates the default home first): its version still reads, the login cannot be told.
	gone := &runtimes.Checker{CodexBin: c.CodexBin, RealHome: c.RealHome, CodexEnv: func(context.Context) []string {
		return codexcli.Env(codexcli.EnvOptions{Home: t.TempDir(), CodexHome: filepath.Join(t.TempDir(), "missing"), Path: []string{"/usr/bin", "/bin"}})
	}}
	if cx := gone.List(context.Background(), true)[2]; !cx.Available || cx.Login == nil || cx.Login.State != "unknown" {
		t.Fatalf("missing Codex home: %+v %+v", cx, cx.Login)
	}
	old := &runtimes.Checker{CodexBin: c.CodexBin, RealHome: c.RealHome, CodexEnv: func(ctx context.Context) []string {
		return append(env(ctx), "FAKECODEX_VERSION=0.150.0")
	}}
	if cx := old.List(context.Background(), true)[2]; cx.Available || cx.UnavailableReason == nil || *cx.UnavailableReason != "version_unsupported" || *cx.Version != "0.150.0" || cx.Login != nil {
		t.Fatalf("too old: %+v", cx)
	}
	missing := &runtimes.Checker{UserPath: func(context.Context) []string { return []string{t.TempDir()} },
		RealHome: c.RealHome, CodexEnv: env}
	if cx := missing.List(context.Background(), true)[2]; cx.Available || *cx.UnavailableReason != "not_found" || cx.BinaryPath != nil || cx.Login != nil {
		t.Fatalf("not found: %+v", cx)
	}
}
