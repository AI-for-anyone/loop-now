// Package app assembles the modules into a server that can be started and stopped.
package app

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	authhelper "loop-now/auth-helper"
	"loop-now/internal/browserhost"
	"loop-now/internal/buildinfo"
	"loop-now/internal/execenv"
	"loop-now/internal/server/agentconfig"
	"loop-now/internal/server/agentruntime"
	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/auth"
	"loop-now/internal/server/browser"
	"loop-now/internal/server/cliauth"
	"loop-now/internal/server/cliimport"
	"loop-now/internal/server/clitemplate"
	cliverifyservice "loop-now/internal/server/cliverify/service"
	"loop-now/internal/server/cloudflared"
	"loop-now/internal/server/config"
	"loop-now/internal/server/confirmation"
	"loop-now/internal/server/content"
	"loop-now/internal/server/conversation"
	"loop-now/internal/server/convimport"
	"loop-now/internal/server/coord"
	"loop-now/internal/server/db"
	"loop-now/internal/server/devices"
	"loop-now/internal/server/drawingactions"
	"loop-now/internal/server/drawinghelper"
	"loop-now/internal/server/drawings"
	"loop-now/internal/server/executor/local"
	"loop-now/internal/server/folders"
	"loop-now/internal/server/httpapi"
	"loop-now/internal/server/inbox"
	"loop-now/internal/server/larkauth"
	"loop-now/internal/server/localmode"
	"loop-now/internal/server/loopctldist"
	"loop-now/internal/server/maintenance"
	"loop-now/internal/server/modelcatalog"
	"loop-now/internal/server/pathpicker"
	"loop-now/internal/server/permissions"
	"loop-now/internal/server/pluginhost"
	"loop-now/internal/server/plugins"
	"loop-now/internal/server/preflight"
	"loop-now/internal/server/progress"
	"loop-now/internal/server/projectaccounts"
	"loop-now/internal/server/push"
	"loop-now/internal/server/relay"
	"loop-now/internal/server/remoteaccess"
	"loop-now/internal/server/runrecord"
	"loop-now/internal/server/runtimes"
	"loop-now/internal/server/selfsigned"
	"loop-now/internal/server/store"
	"loop-now/internal/server/tasks"
	"loop-now/internal/server/tasks/gitbin"
	"loop-now/internal/server/terminal"
	"loop-now/internal/server/textgen"
	"loop-now/internal/server/tunnel"
	"loop-now/internal/server/webui"
)

// WorkRootLockFile is the name of the instance lock file in the work root.
const WorkRootLockFile = ".loop-now-server.lock"

// App is the assembled server.
type App struct {
	CLIImport       *cliimport.Service
	CLIVerification *cliverifyservice.Service
	Installer       *clitemplate.Installer
	CLIAuth         *cliauth.Service
	Cfg             *config.Config
	InstanceID      uuid.UUID
	Log             *slog.Logger

	Store *store.Store
	Coord *coord.Coord
	// dirLock and workLock are the instance locks on the data directory and the work root; they are released last on
	// close.
	dirLock, workLock *db.DirLock
	// Maintenance periodically runs checkpoints and cleans up old logs and backups.
	Maintenance *maintenance.Service
	Executor    *local.Executor
	Conv        *conversation.Service
	Tasks       *tasks.Service
	Folders     *folders.Service
	Config      *agentconfig.Service
	API         *httpapi.Server
	// Browser is the bridge to Loop Now's Chrome extension (Agents' browser tools).
	Browser *browser.Service
	// LocalMode holds the personal edition's "local mode" switches and list of local directories; UserPath resolves and
	// caches the user's PATH.
	LocalMode *localmode.Service
	UserPath  *localmode.UserPath
	// Plugins handles installation and configuration for plugins v2; PluginHost supervises the plugin host when a host
	// entry point is configured, and is nil otherwise.
	Plugins    *plugins.Service
	PluginHost *pluginhost.Supervisor
	// DrawingHelper is the program that draws for Agents and makes pictures of drawings; it runs while it is needed.
	DrawingHelper *drawinghelper.Helper

	listener net.Listener
	// readyWritten records that this process wrote the ready file, which must be removed on exit.
	readyWritten bool
	http         *http.Server
	baseCancel   context.CancelFunc

	// External port (nil when not configured): TLS, accepts only external tokens.
	extListener net.Listener
	external    *http.Server
	// Remote door: the second loopback listener for paired devices, opened at Serve when its setting is on.
	Remote *remoteaccess.Door
	// Tunnel is the Loop Now account and the tunnel to the remote door ("access from phones"); nil when the relay's
	// file in the data folder could not be read.
	Tunnel *tunnel.Manager
	// Terminals runs the console's terminals; Confirmations takes the person's confirmations from the desktop app.
	Terminals     *terminal.Service
	Confirmations *confirmation.Service
	// Push tells the account's phones, through the relay, what needs the person ("Notify my phones"); its Notifier is
	// nil when the relay's file could not be read.
	Push *push.Sources
}

// Options lets tests replace some dependencies.
type Options struct {
	// CLIImportReaderFactory is an explicit isolated synthetic-source fixture.
	CLIImportReaderFactory func(context.Context) (cliimport.Reader, error)
	// Explicit offline installer transport; nil keeps the production HTTP client.
	CLIHTTPClient          *http.Client
	CLIVerificationCommand cliverifyservice.CommandFactory
	// Auth dependencies are replaceable only in isolated offline integration tests.
	CLILoginHelper  cliauth.LoginHelper
	CLIRefresher    cliauth.Refresher
	LarkLoginHelper cliauth.LarkLoginHelper
	LarkRefresher   larkauth.Refresher
	// LarkHTTPTransport is constructor-only isolation for loopback integration tests.
	// Nil preserves the production fixed HTTPS transport; never configured via env/API.
	LarkHTTPTransport http.RoundTripper
	// Listener, when non-nil, is used as is (for tests); otherwise the server listens on the configured listen address.
	Listener net.Listener
	// ExternalListener, when non-nil, is the listener for the external port (for tests; TLS is still enabled with the
	// configured certificate); otherwise the server listens on the configured external listen address.
	ExternalListener net.Listener
	// HomeDirs overrides the home directories used when validating the work root directory (for tests).
	HomeDirs []string
	// CodexBin is the codex executable (for tests); empty means look it up on the user's PATH. ClaudeBin, PiBin, GrokBin
	// and AntigravityBin are the same for claude, pi, grok and agy.
	CodexBin, ClaudeBin, PiBin, GrokBin, AntigravityBin string
	// RealHome replaces the real home directory of the user running the server, where local CLI logins are read (for
	// tests); nil means os.UserHomeDir.
	RealHome func() (string, error)
	// CodexModelsMaxAge and CodexModelsStaleAge replace how old a local CLI's model list may be before a read of the
	// model lists reads it again (1 minute), and how old when the last read may be out of date (10 seconds); for tests.
	CodexModelsMaxAge, CodexModelsStaleAge time.Duration
	// FirstReadTimeout replaces how long the first list of a local CLI's models is waited for (see firstReadTimeout),
	// for tests.
	FirstReadTimeout time.Duration
	// DesktopChannel is the desktop app's channel (see internal/server/confirmation); nil when the app does not run
	// this server.
	DesktopChannel io.ReadWriteCloser
	// Terminal replaces how terminals run (the shell, home folder and timers), for tests; zero: the real ones.
	Terminal terminal.Options
}

// Build runs the checks and assembly in startup order: checks -> instance ID -> model catalog -> migrations -> default
// organization and project -> clean up leftover processes -> restart handling -> reconciliation goroutines. The HTTP
// service starts once Serve is called.
func Build(ctx context.Context, cfg *config.Config, log *slog.Logger, o Options) (a *App, err error) {
	realHome := o.RealHome
	if realHome == nil {
		realHome = os.UserHomeDir
	}
	if cfg.MaxMessageImages <= 0 {
		cfg.MaxMessageImages = 4
	}
	if cfg.MaxMessageImageBytes <= 0 {
		cfg.MaxMessageImageBytes = 5 << 20
	}
	if cfg.MaxMessageImagePixels <= 0 {
		cfg.MaxMessageImagePixels = 20_000_000
	}
	a = &App{Cfg: cfg, Log: log, InstanceID: uuid.Must(uuid.NewV7())}
	defer func() {
		if err != nil {
			a.closeResources()
		}
	}()
	log.Info("server instance starting", "instanceId", a.InstanceID, "config", cfg)
	for _, w := range cfg.Warnings {
		log.Warn(w)
	}

	// Dependency checks.
	dbDir := config.DBDir(cfg.DataDir)
	if err = os.MkdirAll(dbDir, 0o700); err != nil {
		return a, fmt.Errorf("create the data directory: %w", err)
	}
	// One data directory serves only one server process: background maintenance, migrations and the in-memory
	// coordination state all assume this process is the only writer.
	if a.dirLock, err = db.LockDir(dbDir); err != nil {
		if errors.Is(err, db.ErrLocked) {
			return a, fmt.Errorf("data directory %s is already used by another server process (%s): %w", dbDir, config.EnvDataDir, err)
		}
		return a, err
	}
	res, err := preflight.Resolve(ctx, preflight.Options{NodeBin: cfg.NodeBin, ExecBasePath: cfg.ExecBasePath, WorkRoot: cfg.WorkRoot, HomeDirs: o.HomeDirs})
	if err != nil {
		return a, err
	}
	// One work root also serves only one server process: Agent directories, the shared tool and platform files, and all
	// the cleanup done at startup assume this instance is the only one in the work root. Take the lock before creating
	// the database, so a rejected instance does not leave a new database in its own data directory.
	if a.workLock, err = db.LockPath(filepath.Join(res.WorkRoot, WorkRootLockFile)); err != nil {
		if errors.Is(err, db.ErrLocked) {
			return a, fmt.Errorf("work root %s is already used by another server process (%s): %w", res.WorkRoot, config.EnvWorkRoot, err)
		}
		return a, err
	}
	log.Info("startup checks passed", "nodeBin", res.NodeBin, "workRoot", res.WorkRoot, "execBasePath", res.ExecBasePath)
	if a.Store, err = store.Open(ctx, db.Options{Dir: dbDir, Logger: log}); err != nil {
		return a, err
	}
	a.Store.InstanceID = &a.InstanceID

	// loopctl of the same version: verify the build output, install the binary for this platform, put it on the Agent's
	// PATH.
	dist, err := loopctldist.Load(cfg.LoopctlDistDir, buildinfo.Version())
	if err != nil {
		return a, err
	}
	loopctlBin, err := dist.Install(res.WorkRoot)
	if err != nil {
		return a, fmt.Errorf("install loopctl: %w", err)
	}
	log.Info("loopctl installed", "version", dist.Manifest.Version, "binDir", loopctlBin)
	var extTLS *tls.Config
	if cfg.ExternalListenAddr != "" {
		var cert tls.Certificate
		if cfg.ExternalTLSSelfSigned != "" {
			// Self-signed certificate maintained by the server itself: it covers the loopback addresses and the
			// external listen host; loopctl uses cert.pem as --ca-file.
			host, _, _ := net.SplitHostPort(cfg.ExternalListenAddr)
			c, certPath, generated, err := selfsigned.Load(cfg.ExternalTLSSelfSigned, []string{host}, time.Now())
			if err != nil {
				return a, fmt.Errorf("prepare the self-signed certificate for the external port: %w", err)
			}
			log.Info("external port uses a self-signed certificate", "cert", certPath, "generated", generated)
			cert = c
		} else {
			c, err := tls.LoadX509KeyPair(cfg.ExternalTLSCert, cfg.ExternalTLSKey)
			if err != nil {
				return a, fmt.Errorf("read the TLS certificate for the external port: %w", err)
			}
			cert = c
		}
		extTLS = &tls.Config{MinVersion: tls.VersionTLS12, Certificates: []tls.Certificate{cert}}
	}

	// The model catalog: each runtime's models, as its CLI on this computer lists them (read in the background below).
	models := modelcatalog.NewRegistry(nil)

	templates, err := clitemplate.Load(cfg.CLITemplateDir)
	if err != nil {
		return a, err
	}
	// A new version's first start: copy the databases before its migrations change them, so the version before can
	// open the copy again. Not starting beats migrating without a way back.
	if path, err := maintenance.BackupBeforeMigrating(ctx, a.Store, cfg.BackupDir, time.Now()); err != nil {
		return a, err
	} else if path != "" {
		log.Info("backed up the databases before migrating them; the version before can open this copy", "dir", path)
	}
	if err = a.Store.Migrate(ctx, log); err != nil {
		return a, err
	}
	// Once old task events are pruned (maintenance) most of a long-used data.db can be free pages, which SQLite never
	// gives back to the disk: rewrite it once at start, before anything else uses it, when that is so. Not fatal.
	compactStart := time.Now()
	if r, err := a.Store.Pool.CompactIfMostlyFree(ctx, db.DefaultCompactLimits); err != nil {
		log.Warn("could not rewrite the database without its free space", "err", err)
	} else if r.Ran {
		log.Info("rewrote the database without its free space", "beforeBytes", r.Before, "afterBytes", r.After, "durationMs", time.Since(compactStart).Milliseconds())
	} else if r.Free >= db.DefaultCompactLimits.MinFree {
		log.Info("did not rewrite the database without its free space", "limit", r.Skipped, "fileBytes", r.Before, "freeBytes", r.Free, "liveBytes", r.Live,
			"minFreeBytes", db.DefaultCompactLimits.MinFree, "maxLiveBytes", db.DefaultCompactLimits.MaxLive)
	}
	defaults, err := a.Store.EnsureDefaults(ctx, cfg.DefaultOrgName, cfg.DefaultProjectName)
	if err != nil {
		return a, err
	}
	// Revoke all Agent tokens issued by the previous run: those Pi processes exited along with the server.
	if n, err := a.Store.RevokeAgentTokensNotFrom(ctx, a.InstanceID); err != nil {
		return a, err
	} else if n > 0 {
		log.Info("revoked the Agent tokens issued by the previous server run", "count", n)
	}
	// Listen first: the address of the Agent-only API must be known before any Pi starts.
	a.listener = o.Listener
	if a.listener == nil {
		if a.listener, err = net.Listen("tcp", cfg.ListenAddr); err != nil {
			return a, fmt.Errorf("listen on %s: %w", cfg.ListenAddr, err)
		}
	}

	a.Coord = coord.New(coord.Options{StreamMaxLen: cfg.EventStreamMaxLen, OverviewMaxLen: cfg.OverviewMaxLen})

	installer := clitemplate.NewInstaller(res.WorkRoot, cfg.CLIInstallTimeout, o.CLIHTTPClient)
	a.Installer = installer
	if err = restoreInstallFailures(ctx, a.Store, installer, templates); err != nil {
		return a, err
	}
	recorder := &runrecord.Recorder{Store: a.Store, Log: log}
	text := content.TextRules{Extensions: cfg.TextEditExtensions, MaxBytes: cfg.TextEditMax}
	a.Config = &agentconfig.Service{
		Store: a.Store, Models: models, Templates: templates, OrgID: defaults.Organization.ID, Logger: log, DefaultMode: a.Store.PermissionDefaultMode,
		Limits: agentconfig.Limits{MaxUploadFile: cfg.MaxUploadFile, MaxSkillArchive: cfg.MaxSkillArchive, MaxSkillEntries: cfg.MaxSkillEntries, MaxCredential: cfg.MaxCredential, Text: text},
	}
	a.LocalMode = &localmode.Service{Store: a.Store}
	a.Config.LocalAccess = a.LocalMode.Access
	a.UserPath = localmode.NewUserPath(log, localmode.DefaultUserPathTimeout)
	// When a switch that uses the user's PATH (cli, git) is on, resolve it in the background ahead of time, so the
	// first Pi start or pull does not wait for the login shell.
	if settings, err := a.Store.GetLocalModeSettings(ctx); err != nil {
		return a, err
	} else if settings.CLI || settings.Git {
		a.UserPath.Start()
	}

	// The helper assets (the Codex service tier Pi extension, the CLI verification guard, the Google helpers) are
	// installed content-addressed under platform/auth-helper/<digest>/: files from different builds never overwrite
	// each other.
	platformDir := filepath.Join(res.WorkRoot, "platform")
	if err = os.MkdirAll(platformDir, 0700); err != nil {
		return a, err
	}
	authRoot, err := authhelper.Install(filepath.Join(platformDir, "auth-helper"))
	if err != nil {
		return a, err
	}
	helperStopGrace := cfg.PiStopGrace
	if helperStopGrace <= 0 {
		helperStopGrace = 2 * time.Second
	}
	if err = a.Store.SettleCredentialWipes(ctx); err != nil {
		return a, err
	}
	projectCredentials := projectaccounts.New(a.Store, templates, cfg.MaxCredential, log)
	googleHelper := &cliauth.ProcessHelper{Options: cliauth.HelperOptions{WorkRoot: platformDir, StopGrace: cfg.PiStopGrace, Runtime: func(ctx context.Context) (cliauth.HelperRuntime, error) {
		template, ok := templates.Get("gcloud")
		if !ok {
			return cliauth.HelperRuntime{}, cliauth.ErrUnavailable
		}
		if _, e := installer.Ensure(ctx, template); e != nil {
			return cliauth.HelperRuntime{}, e
		}
		sdk, python := installer.GoogleRuntimePaths(template)
		return cliauth.HelperRuntime{SDKRoot: sdk, PythonRoot: python, Script: filepath.Join(authRoot, "google_auth.py")}, nil
	}}}
	var googleLogin cliauth.LoginHelper = googleHelper
	var googleRefresh cliauth.Refresher = googleHelper
	if o.CLILoginHelper != nil {
		googleLogin = o.CLILoginHelper
	}
	if o.CLIRefresher != nil {
		googleRefresh = o.CLIRefresher
	}
	googleCoordinator := cliauth.NewCoordinator(a.Store, googleRefresh, cliauth.CoordinatorOptions{RefreshTimeout: cfg.AuthRefreshTimeout, RecordTimeout: cfg.AuthRecordTimeout, WaitTimeout: cfg.AuthIPCTimeout}, log)
	a.CLIAuth = cliauth.NewService(a.Store, googleLogin, googleCoordinator, cliauth.ServiceOptions{LoginTimeout: cfg.AuthLoginTimeout, RecordTimeout: cfg.AuthRecordTimeout}, log)
	var larkRefresh larkauth.Refresher = larkauth.NewClient(nil)
	if o.LarkLoginHelper != nil {
		a.CLIAuth.Lark = o.LarkLoginHelper
	}
	if o.LarkRefresher != nil {
		larkRefresh = o.LarkRefresher
	}
	a.CLIAuth.LarkCoordinator = larkauth.NewCoordinator(a.Store, larkRefresh, larkauth.CoordinatorOptions{RefreshTimeout: cfg.AuthRefreshTimeout, RecordTimeout: cfg.AuthRecordTimeout, WaitTimeout: cfg.AuthIPCTimeout}, log)
	larkRuntime, err := configureLarkExecution(ctx, cfg, res.WorkRoot, a.CLIAuth.LarkCoordinator, o.LarkHTTPTransport)
	if err != nil {
		return a, fmt.Errorf("Lark user runtime is unavailable: %w", err)
	}
	var larkFactory func(context.Context, local.LarkRuntimeRequest) (local.LarkRuntime, error)
	if larkRuntime != nil {
		larkFactory = larkRuntime.open
	}
	a.CLIVerification, err = cliverifyservice.New(ctx, a.Store, templates, installer, googleCoordinator, cliverifyservice.Options{Concurrency: cfg.CLIProbeConcurrency, WorkRoot: res.WorkRoot, GoogleEntry: filepath.Join(authRoot, "google_verify.py"), NodeBin: res.NodeBin, GuardEntry: filepath.Join(authRoot, "cli_verify_guard.mjs"), InstallTimeout: cfg.CLIInstallTimeout, ProbeTimeout: cfg.CLIProbeTimeout, RecordTimeout: cfg.AuthRecordTimeout, StopGrace: helperStopGrace, CommandFactory: o.CLIVerificationCommand}, log)
	if err != nil {
		return a, err
	}
	a.CLIAuth.Account = projectCredentials.Get
	projectCredentials.CancelCLILogins = a.CLIAuth.CancelLogins
	a.Config.CancelProjectCLILogins = a.CLIAuth.CancelProject
	if err = a.Store.RecoverProjectCLIAuthOperations(ctx); err != nil {
		return a, err
	}

	a.Config.Accounts = projectCredentials
	projectCredentials.Changed = func(id uuid.UUID) {
		if a.Config.AgentChanged != nil {
			a.Config.AgentChanged(id)
		}
	}
	host, _ := os.Hostname()
	username := ""
	if u, err := user.Current(); err == nil {
		username = u.Username
	}
	taskSource := &tasks.Source{Models: models, Normal: a.Config, Store: a.Store, WorkRoot: res.WorkRoot, GitBin: res.GitBin, Git: gitbin.New(res.GitBin, func(ctx context.Context) []string {
		// The user's own PATH first, as their terminal sees it, then the server's.
		return append(a.UserPath.Dirs(ctx), filepath.SplitList(os.Getenv("PATH"))...)
	}), BasePath: res.ExecBasePath, MaxSessionBytes: cfg.TaskMaxSession, CloneTimeout: cfg.GitCloneTimeout, Templates: templates, Installer: installer}
	taskSource.EnableLarkOverlay()
	taskSource.Log = log
	taskSource.LocalAccess = a.LocalMode.Access
	taskObserver := &tasks.Observer{Store: a.Store, Normal: recorder, Timeout: cfg.TaskRecordTimeout, Log: log}
	// config.Load always provides the context folder root and the folder upload limit; they are empty when the config
	// is built directly (tests): the root then goes under the work root directory (never into the process's current
	// directory) and the limit takes its default.
	contextDir, maxFolderUpload := cfg.ContextDir, cfg.MaxFolderUpload
	if contextDir == "" {
		contextDir = filepath.Join(res.WorkRoot, "context")
	}
	if maxFolderUpload <= 0 {
		maxFolderUpload = 1 << 30
	}
	// Permission requests: what a runtime asks to do outside Full access, waiting for a person. Requests a stopped server
	// left pending are cancelled first (no runtime waits for them); the Inbox and the streams are added below.
	permissionSvc := &permissions.Service{Store: a.Store, Log: log}
	if err = permissionSvc.CancelLeftOver(ctx); err != nil {
		return a, fmt.Errorf("cancel left-over permission requests: %w", err)
	}
	a.Executor = local.New(local.Options{Models: models, Hooks: appHooks{a}, Permissions: permissionSvc, LarkFactory: larkFactory, GoogleResolver: googleCoordinator, GoogleRuntimeEntry: filepath.Join(authRoot, "google_runtime.py"),
		CodexServiceTierExtension: filepath.Join(authRoot, "codex-service-tier.mjs"),
		PiPermissionGateExtension: filepath.Join(authRoot, "pi-permission-gate.mjs"),
		PiToolsExtension:          filepath.Join(authRoot, "pi-loop-now-tools.mjs"),
		WorkRoot:                  res.WorkRoot, PiBin: o.PiBin, GitBin: res.GitBin, ExecBasePath: res.ExecBasePath, Passthrough: cfg.ExecEnvPassthrough,
		Username: username, MaxProcesses: cfg.PiMaxProcesses, IdleTimeout: cfg.PiIdleTimeout, StartTimeout: cfg.PiStartTimeout,
		StopGrace: cfg.PiStopGrace, AbortTimeout: cfg.AbortTimeout, ACPBackgroundWait: cfg.ACPBackgroundWait, CloneTimeout: cfg.GitCloneTimeout, InstanceID: a.InstanceID, Hostname: host,
		StderrTailBytes: cfg.PiStderrTailBytes, Observer: taskObserver,
		Tokens: agentTokens{st: a.Store, instance: a.InstanceID}, AgentURL: agentURL(a.listener.Addr()), LoopctlBinDir: loopctlBin, ContextDir: contextDir, UserPath: a.UserPath.Dirs,
		CodexBin: o.CodexBin, ClaudeBin: o.ClaudeBin, GrokBin: o.GrokBin, AntigravityBin: o.AntigravityBin, RealHome: o.RealHome,
		BrowserRelease: func(id uuid.UUID) {
			if a.Browser != nil {
				a.Browser.Release(id)
			}
		},
	}, taskSource, templates, installer, log)
	// The browser bridge: the extension connects with one key kept in the data folder, which it finds in the
	// development copy's loop-now.json, gets for a pairing code, or asks Chrome's native messaging helper for; browser
	// tools ask through the same permission requests as other tools.
	consoleURL := strings.TrimSuffix(agentURL(a.listener.Addr()), "/agent/v1")
	extKey, keyErr := browser.LoadKey(cfg.DataDir)
	if keyErr != nil {
		log.Warn("the browser extension cannot connect: no key", "err", keyErr)
	}
	var extFolder browser.Folder
	if keyErr == nil {
		var extErr error
		extFolder, extErr = browser.PrepareFolder(cfg.BrowserExtensionDir, filepath.Join(cfg.DataDir, "browser-extension"), consoleURL, extKey)
		if extErr != nil {
			log.Warn("the browser extension's development folder is not available", "err", extErr)
		}
	}
	a.Browser = &browser.Service{Store: a.Store, Callers: a.Executor, Asker: permissionSvc, Log: log.With("component", "browser"),
		Folder: extFolder.Path, Key: extKey, Bundled: extFolder.Version, Reveal: browser.RevealInFileManager,
		Server: consoleURL, StoreURL: browserhost.StoreURL()}
	if keyErr == nil {
		a.Browser.NativeHost = nativeHost(cfg, consoleURL, extKey, log)
	}
	a.Config.Releaser = a.Executor
	taskSource.ForkBaseline = a.Executor.ForkBaseline
	taskSource.ClaudeProjects = a.Executor.ClaudeProjectsDir
	taskSource.PurgeClaudeFolder = a.Executor.PurgeClaudeWorktree
	taskSource.KeepsSessions = a.Executor.KeepsSessions
	taskSource.HandoffBudget = cfg.ContextHandoffTokens
	// Preserve unresolved handoff process evidence before generic cleanup can
	// remove stale PID records. Missing/invalid provenance fails closed.
	var protectedLark []local.PendingRuntimeHandoff
	var pendingLark []store.TaskLarkRecoveryAction
	var readErr error
	pendingLark, readErr = a.Store.PendingTaskLarkRecovery(ctx)
	if readErr != nil {
		return a, readErr
	}
	protectedLark, err = larkPendingHandoffs(pendingLark)
	if err != nil {
		return a, err
	}
	if err = a.Executor.CleanupStaleExceptPending(ctx, protectedLark); err != nil {
		return a, err
	}
	// Background tasks do not outlive the runtime processes of an earlier server: those still recorded as running become
	// unknown.
	if err = tasks.ReconcileBackgroundTasks(ctx, a.Store, time.Now()); err != nil {
		return a, err
	}
	if err = a.retireModelAccounts(ctx, platformDir); err != nil {
		return a, err
	}
	if err = a.recoverPendingLarkSwitches(ctx, pendingLark, larkRuntime, cfg.TaskRecordTimeout); err != nil {
		return a, err
	}

	a.Conv = conversation.New(a.Store, a.Coord, a.Executor, conversation.Options{
		InstanceID: a.InstanceID, MaxMessage: cfg.MaxMessage, ReconcileInterval: cfg.ReconcileInterval, HandoffBudget: cfg.ContextHandoffTokens,
	}, log)
	taskSource.PauseNormal = a.Conv.PauseDispatch
	taskSource.FreezeNormal = a.Executor.FreezeForFork
	a.Tasks = tasks.New(a.Store, a.Config, a.Executor, tasks.Options{InstanceID: a.InstanceID, MaxSteps: cfg.TaskMaxSteps, MaxEdges: cfg.TaskMaxEdges, MaxVisits: cfg.TaskMaxVisits, MaxRequest: cfg.TaskMaxRequest, MaxArtifact: cfg.TaskMaxArtifact, ReconcileInterval: cfg.TaskReconcileInterval, RecordTimeout: cfg.TaskRecordTimeout}, log)
	a.Tasks.Source = taskSource
	if larkRuntime != nil {
		a.Tasks.LarkSwitchNative = larkRuntime
	}
	a.Tasks.Coord = a.Coord
	recorder.StatusChanged = a.Conv.EmitAgentStatus
	recorder.BackgroundChanged = a.Conv.BackgroundChanged
	recorder.CallChanged = a.Conv.CallChanged
	recorder.Compacted = a.Conv.Compacted
	a.Executor.SetFollowUps(a.Conv)
	a.Config.AgentChanged = a.Conv.EmitAgentStatus
	if err = a.configureCLIImport(ctx, cfg, o, templates, res.WorkRoot); err != nil {
		return a, err
	}
	a.Config.AgentRemoved = a.Conv.EmitAgentStatus // push a removal event when an Agent is deleted

	inboxSvc := &inbox.Service{Tasks: a.Tasks, St: a.Store, Co: a.Coord, Conv: a.Conv, Log: log, O: inbox.Options{
		MaxMessage: cfg.MaxInboxMessage, PreviewChars: cfg.InboxPreviewChars, PageDefault: 20, PageMax: cfg.InboxPageMax,
		DefaultOrgID: defaults.Organization.ID, QuestionTTL: cfg.InboxQuestionTTL,
	}}
	taskSource.CloseQuestion = store.CloseInboxQuestion
	taskSource.ViewQuestion = inboxSvc.ViewQuestion
	a.Tasks.SystemNotice = inboxSvc.SystemNotice
	a.Tasks.InboxCancelled = inboxSvc.EmitCancelled
	a.Conv.InboxCancelled = inboxSvc.EmitCancelled
	a.Tasks.QuestionMaintenance = inboxSvc.ReconcileQuestions

	// The Loop Now account: its file (credential, address, switches) lives in the data folder. Through it the account's
	// phones hear about approvals and questions waiting for the person, tasks that completed or blocked, and long replies.
	relayClient := &relay.Client{BaseURL: cfg.RelayURL}
	account := &relay.Account{Client: relayClient, Path: filepath.Join(cfg.DataDir, "relay", "host.json"), HostName: relay.ComputerName, Log: log}
	accountErr := account.Load()
	a.Push = &push.Sources{St: a.Store, Log: log}
	if accountErr == nil {
		a.Push.N = &push.Notifier{Account: account, Client: relayClient, Log: log}
	}
	a.Store.TaskStatusChanged = a.Push.TaskStatusChanged
	a.Conv.RunEnded = a.Push.RunEnded

	a.Folders = folders.New(a.Store, folderGitAccess(a.Config, templates, installer, res.WorkRoot, res.ExecBasePath, &gitLocalIdentity{modes: a.LocalMode, userPath: a.UserPath, gitBin: res.GitBin}),
		folders.Options{WorkRoot: res.WorkRoot, ContextDir: contextDir, MaxUpload: maxFolderUpload, GitBin: res.GitBin, CloneTimeout: cfg.GitCloneTimeout}, log)

	a.Store.ImageMaxCount = cfg.MaxMessageImages
	a.Tasks.Hooks = appHooks{a}
	console, consoleSource, err := consoleFiles(cfg.WebDir)
	if err != nil {
		return a, err
	}
	if console != nil {
		log.Info("console is served by the server", "source", consoleSource)
	} else {
		log.Info("no console files on the server; serving the API only (use vite in development, or set " + config.EnvWebDir + ")")
	}
	a.DrawingHelper = newDrawingHelper(cfg, res, console, log)
	a.API = &httpapi.Server{Hooks: appHooks{a}, CLIImport: a.CLIImport, CLIVerification: a.CLIVerification, CLIAuth: a.CLIAuth, ProjectCredentials: projectCredentials,
		O: httpapi.Options{
			AllowedHosts: cfg.AllowedHosts, ConsoleOrigins: cfg.ConsoleOrigins, Console: webui.Handler(console), SSEKeepalive: cfg.SSEKeepalive, TaskEventPoll: cfg.TaskEventPoll, Defaults: defaults,
			Limits: apitypes.Limits{MaxMessageImages: cfg.MaxMessageImages, MaxMessageImageBytes: cfg.MaxMessageImageBytes, MaxMessageImagePixels: cfg.MaxMessageImagePixels, MaxUploadFile: cfg.MaxUploadFile, MaxFolderUpload: maxFolderUpload, MaxMessage: cfg.MaxMessage, MaxInboxMessage: cfg.MaxInboxMessage, MaxSkillArchive: cfg.MaxSkillArchive,
				MaxSkillEntries: cfg.MaxSkillEntries, MaxCredential: cfg.MaxCredential,
				TextEdit: apitypes.TextEdit{MaxBytes: cfg.TextEditMax, Extensions: cfg.TextEditExtensions},
				Drawing:  apitypes.DrawingLimits{MaxBytes: drawings.MaxBytes, MaxFileBytes: drawings.MaxFileBytes, MaxElements: drawings.MaxElements}},
		},
		Config: a.Config, Conv: a.Conv, Models: models, Templates: templates, Installer: installer, Store: a.Store, Coord: a.Coord,
		Tasks: a.Tasks, Records: &runrecord.Service{Store: a.Store}, Inbox: inboxSvc, Folders: a.Folders, LocalMode: a.LocalMode, Log: log,
		Runtimes: &runtimes.Checker{UserPath: a.UserPath.Dirs, RealHome: realHome, ExecBasePath: res.ExecBasePath, HelperEnv: a.Executor.ClaudeHelperEnv,
			CodexEnv: a.Executor.CodexHelperEnv, CodexBin: o.CodexBin, ClaudeBin: o.ClaudeBin, ACPEnv: a.Executor.ACPHelperEnv, GrokBin: o.GrokBin, AntigravityBin: o.AntigravityBin,
			PiEnv: a.Executor.PiHelperEnv, PiBin: o.PiBin, PiLogin: a.Executor.PiLoginState},
	}
	a.API.RuntimeQuotas = &runtimes.Quotas{Checker: a.API.Runtimes, Log: log}
	// Writing with AI uses the local CLIs' own logins, their status (with its cache) and their live model lists, which
	// are read again in the background when they have grown old, as on GET /runtimes.
	a.API.TextGeneration = &textgen.Service{Store: a.Store, Models: models, Runner: a.Executor, Log: log,
		Statuses: func(ctx context.Context) []runtimes.Status {
			if a.API.ModelListRead != nil {
				a.API.ModelListRead("")
			}
			return a.API.Runtimes.List(ctx, false)
		}}
	// The console in a browser asks the server for this computer's own dialog to choose a path (the desktop app has its
	// own); it works on macOS in a logged-in desktop session.
	a.API.PathPicker = &pathpicker.Picker{Log: log}
	a.API.Browser = a.Browser
	a.API.Drawings = &drawings.Service{Store: a.Store, Events: a.Coord, ContextDir: contextDir, KeepDir: filepath.Join(platformDir, "drawings"), Log: log}
	a.Config.ProjectRemoved = a.API.Drawings.ProjectDeleted
	// The projects' progress drawings follow their tasks: whatever a card says has a call here when it changes.
	a.API.Progress = &progress.Service{Store: a.Store, Drawings: a.API.Drawings, Log: log.With("component", "progress")}
	if cfg.DrawingHelper != "" {
		a.API.Progress.Route = progress.RouteWith(a.DrawingHelper)
	}
	a.API.Drawings.CameBack = a.API.Progress.CameBack
	a.Tasks.TaskUpdated = a.API.Progress.Changed
	a.Config.ProjectRenamed = a.API.Progress.Changed
	inboxSvc.TaskQuestionSettled = a.API.Progress.TaskChanged
	inboxSvc.Created = func(m store.InboxMessage) {
		a.Push.InboxCreated(m)
		if m.Task != nil && m.Question != nil {
			a.API.Progress.TaskChanged(m.Task.TaskID)
		}
	}
	a.API.DrawingActions = &drawingactions.Service{Store: a.Store, Drawings: a.API.Drawings, Program: a.DrawingHelper, Callers: a.Executor, ContextDir: contextDir, Log: log.With("component", "drawings")}
	a.Conv.DrawingNote, a.Tasks.DrawingNote = a.API.DrawingActions.ShownNote, a.API.DrawingActions.ShownNote
	// Importing conversations reads only Claude Code's and Codex's conversation records on this computer.
	a.API.ConvImport = &convimport.Service{Store: a.Store, ClaudeProjects: a.Executor.ClaudeProjectsDir, CodexHome: a.Executor.CodexHome,
		Models: models, WorkRoot: res.WorkRoot, OrgID: defaults.Organization.ID, AgentCreated: a.Conv.EmitAgentStatus, DefaultMode: a.Store.PermissionDefaultMode,
		Home: realHome, Excluded: append(convimport.TemporaryFolders(), res.WorkRoot)}
	// A request is asked in the Inbox too; its changes go to the Agent's stream, or the task node's.
	permissionSvc.Inbox = inboxSvc
	permissionSvc.Changed = func(r store.PermissionRequest) {
		a.Push.PermissionRequested(r)
		if r.TaskID != nil {
			a.API.Progress.TaskChanged(*r.TaskID)
		}
		switch {
		case r.RunID != nil:
			a.Conv.PermissionsChanged(r.AgentID, *r.RunID)
		case r.TaskTurnID != nil:
			ctx, cancel := context.WithTimeout(context.Background(), cfg.TaskRecordTimeout)
			defer cancel()
			if err := tasks.EmitNodePermissionRequests(ctx, a.Store, *r.TaskTurnID); err != nil {
				log.Warn("failed to send a node's permission requests", "turnId", *r.TaskTurnID, "err", err)
			}
		}
	}
	a.API.Permissions = permissionSvc
	a.API.Instances = a.Executor
	// The local ACP commands people added are runtimes too, before anything runs.
	a.API.ApplyACPCommands(ctx)
	if err = a.assemblePlugins(cfg, res, log); err != nil {
		return a, err
	}
	baseCtx, baseCancel := context.WithCancel(context.Background())
	a.baseCancel = baseCancel
	// The model lists of the local CLIs are read at startup, on the timer, when GET /runtimes?refresh=true asks, and in
	// the background when the lists are read and one has grown old. Pi's is always read (its Agents have no other
	// list); with CodexModelsRefresh 0 (tests) the others' are not, and Pi's only once at startup.
	models.KeepModelsInUse(a.agentSetToModel)
	reads := map[string]func(context.Context) bool{
		agentruntime.Pi: func(ctx context.Context) bool { return a.readPiModels(ctx, models) },
	}
	claudeListed := make(chan struct{}) // closed once Claude Code has listed its models, or could not
	claudeAnswered := sync.OnceFunc(func() { close(claudeListed) })
	if cfg.CodexModelsRefresh > 0 {
		reads[agentruntime.ClaudeCode] = func(ctx context.Context) bool { return a.readClaudeModels(ctx, models, claudeAnswered) }
		reads[agentruntime.Codex] = func(ctx context.Context) bool { return a.readCodexModels(ctx, models) }
		for runtime := range acpProviders {
			reads[runtime] = func(ctx context.Context) bool { return a.readACPModels(ctx, models, runtime) }
		}
	}
	readers := map[string]*localModelReader{}
	for runtime, read := range reads {
		r := &localModelReader{maxAge: o.CodexModelsMaxAge, staleAge: o.CodexModelsStaleAge, now: time.Now, read: read}
		if r.maxAge <= 0 {
			r.maxAge = localModelsMaxAge
		}
		if r.staleAge <= 0 {
			r.staleAge = localModelsStaleAge
		}
		readers[runtime] = r
	}
	// Pi's and Claude Code's lists are read once before anything is dispatched (a few seconds at most): the messages a
	// restart left queued for Agents on Pi, or set to a version of Claude, run right away, and without the list their
	// models would not be found. A CLI that is not installed answers at once; one that takes longer is read on in the
	// background, as are the sizes of Claude Code's models.
	firstRead := o.FirstReadTimeout
	if firstRead <= 0 {
		firstRead = firstReadTimeout
	}
	first, cancelFirst := context.WithTimeout(ctx, firstRead)
	claude, readsClaude := readers[agentruntime.ClaudeCode]
	if readsClaude {
		go a.localModelRefresher(baseCtx, claude, cfg.CodexModelsRefresh)
	}
	readers[agentruntime.Pi].refresh(first)
	if readsClaude {
		select {
		case <-claudeListed:
		case <-first.Done():
		}
	}
	cancelFirst()
	// The others' (Codex, Grok, Antigravity) take seconds more, so the start does not wait for them. Whoever needs one
	// of their models before its first list was read waits for it (AwaitModel).
	for runtime, r := range readers {
		if r == claude {
			continue
		}
		if !r.wasRead() {
			read, listed := r.read, models.ExpectFirstList(runtime, firstRead)
			r.read = func(ctx context.Context) bool {
				stale := read(ctx)
				if ctx.Err() == nil { // else it was cut off: the server ends, or whoever asked for the read has gone
					listed()
				}
				return stale
			}
		}
		go a.localModelRefresher(baseCtx, r, cfg.CodexModelsRefresh)
	}
	a.API.RefreshLocalModels = func(ctx context.Context) {
		var wg sync.WaitGroup
		for _, r := range readers {
			wg.Go(func() { r.refresh(ctx) })
		}
		wg.Wait()
	}
	// The runtime status reads Grok's and Antigravity's login from these reads instead of going online itself.
	if a.API.Runtimes != nil && cfg.CodexModelsRefresh > 0 {
		a.API.Runtimes.ACPLogin = a.Executor.ACPLoginState
	}
	a.API.ModelListRead = func(provider string) {
		for runtime, r := range readers {
			if provider == "" || runtimeListsProvider(runtime, provider) {
				r.touch(baseCtx)
			}
		}
	}
	// Folders: mark interrupted pulls as failed and empty the trash; before any Pi starts, replay once the manual edits
	// from retired folder sources that never reached disk.
	if err = a.Folders.Start(ctx); err != nil {
		return a, err
	}
	legacy, err := a.Folders.ApplyLegacyFolderSources(ctx)
	if err != nil {
		return a, fmt.Errorf("replay retired folder sources: %w", err)
	}
	if legacy.Sources > 0 || legacy.UnclonedGitDirs > 0 {
		log.Info("replayed retired folder sources", "sources", legacy.Sources, "filesWritten", legacy.FilesWritten, "filesDeleted", legacy.FilesDeleted,
			"filesSkipped", legacy.FilesSkipped, "unclonedGitSources", legacy.UnclonedGitDirs)
	}
	for _, p := range local.AncestorEntryFiles(res.WorkRoot) {
		log.Warn("a context entry file sits in a parent directory of the work root; Pi reads it into every Agent's system prompt, so move it away", "path", p)
	}
	if err = a.Conv.Start(ctx); err != nil {
		return a, err
	}
	if err = a.Tasks.Start(ctx); err != nil {
		return a, err
	}
	a.API.Drawings.Start()
	a.API.Progress.Start()
	a.Maintenance = maintenance.Start(a.Store, maintenance.Options{BackupDir: cfg.BackupDir, BackupKeep: cfg.BackupKeep}, log)

	a.Conv.StartSleepMaintenance(cfg.SleepScanInterval, cfg.SleepScanBatch, func(id uuid.UUID) {
		a.Tasks.Kick(id)
		if instances, e := a.Store.TaskInstances(context.Background(), id); e == nil {
			for _, inst := range instances {
				a.Tasks.KickInbox(inst.ID)
			}
		}
	})
	a.http = &http.Server{Handler: a.API.Handler(), ReadHeaderTimeout: 10 * time.Second,
		BaseContext: func(net.Listener) context.Context { return baseCtx }}
	// The remote door serves the same console to paired devices; it opens at Serve when its setting is on.
	a.API.Devices = &devices.Service{Store: a.Store}
	if err := a.setupTerminal(baseCtx, cfg, o, log); err != nil {
		return a, err
	}
	a.Remote = &remoteaccess.Door{Store: a.Store, Handler: a.API.RemoteHandler(), BaseContext: baseCtx, Log: log}
	a.API.RemoteAccess = a.Remote
	// The tunnel, with the Loop Now account read above.
	if accountErr != nil {
		log.Error("could not read the relay file; signing in to a Loop Now account is off until it is fixed or removed", "err", accountErr)
	} else {
		a.Tunnel = &tunnel.Manager{Account: account, Client: relayClient, Door: a.Remote, Log: log,
			Installer: &cloudflared.Installer{Dir: filepath.Join(cfg.DataDir, "tools", "cloudflared"), Configured: cfg.CloudflaredPath, Log: log,
				PathDirs: func(ctx context.Context) []string {
					return append(a.UserPath.Dirs(ctx), filepath.SplitList(os.Getenv("PATH"))...)
				}}}
		// Devices paired through the account lose the terminal at once when this computer leaves it.
		account.OnChange = func() {
			a.Tunnel.AccountChanged()
			a.API.TerminalAccessChanged()
		}
		a.API.Relay = a.Tunnel
	}
	if extTLS != nil {
		ln := o.ExternalListener
		if ln == nil {
			if ln, err = net.Listen("tcp", cfg.ExternalListenAddr); err != nil {
				return a, fmt.Errorf("listen on external port %s: %w", cfg.ExternalListenAddr, err)
			}
		}
		a.extListener = tls.NewListener(ln, extTLS)
		a.external = &http.Server{Handler: a.API.ExternalHandler(dist.Handler()), ReadHeaderTimeout: 10 * time.Second,
			BaseContext: func(net.Listener) context.Context { return baseCtx }}
	}
	return a, nil
}

// ExternalAddr returns the actual listen address of the external port; empty when it is not enabled.
func (a *App) ExternalAddr() string {
	if a.extListener == nil {
		return ""
	}
	return a.extListener.Addr().String()
}

// Addr returns the actual listen address.
func (a *App) Addr() string { return a.listener.Addr().String() }

// Serve serves HTTP until Shutdown.
func (a *App) Serve() error {
	if a.external != nil {
		a.Log.Info("serving the external port (TLS)", "addr", a.ExternalAddr())
		go func() {
			if err := a.external.Serve(a.extListener); err != nil && !errors.Is(err, http.ErrServerClosed) {
				a.Log.Error("external port stopped serving", "err", err)
			}
		}()
	}
	if a.PluginHost != nil {
		settings, err := a.Store.GetPluginSettings(context.Background())
		if err != nil {
			return fmt.Errorf("read plugin settings: %w", err)
		}
		a.PluginHost.Start(settings.Disabled)
		a.Plugins.WakeOnCommit()
	}
	if err := a.Remote.Start(context.Background()); err != nil {
		return err
	}
	if a.Tunnel != nil {
		a.Tunnel.Start()
	}
	a.Log.Info("serving", "addr", a.Addr())
	if a.Cfg.ReadyFile != "" {
		// The listener has long been open and connections queue up before Serve starts, so writing the ready file now
		// cannot lead anyone to connect to a port that does not answer yet.
		ready := Ready{URL: "http://" + a.Addr(), PID: os.Getpid(), Version: buildinfo.Version()}
		if a.external != nil {
			ready.ExternalURL = "https://" + a.ExternalAddr()
		}
		if err := writeReadyFile(a.Cfg.ReadyFile, ready); err != nil {
			return fmt.Errorf("write the ready file %s: %w", a.Cfg.ReadyFile, err)
		}
		a.readyWritten = true
	}
	if err := a.http.Serve(a.listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

// Shutdown exits gracefully: stop accepting requests, stop dispatching, end all Pi processes. Runs in progress keep
// their current state and are marked as interrupted by a server restart at the next startup.
func (a *App) Shutdown(ctx context.Context) error {
	var errs []error
	if a.http != nil {
		// Terminals first, so their connections close as "going away" rather than "access lost" (the shared context
		// below ends them too); their shells end with them.
		if a.Terminals != nil {
			a.Terminals.Shutdown(ctx)
		}
		// SSE connections never end by themselves: cancel the context shared by all requests so event streams exit
		// quickly, then wait for the remaining requests.
		a.baseCancel()
		if a.Tunnel != nil {
			// cloudflared first, so phones see the tunnel go away rather than a closed door behind it.
			a.Tunnel.Close()
			a.Tunnel.Account.Close()
		}
		if a.Push != nil && a.Push.N != nil {
			// Events still waiting for the relay are dropped.
			a.Push.N.Close()
		}
		if a.Remote != nil {
			_ = a.Remote.Close()
		}
		if a.external != nil {
			if err := a.external.Shutdown(ctx); err != nil {
				_ = a.external.Close()
			}
		}
		if err := a.http.Shutdown(ctx); err != nil {
			_ = a.http.Close()
		}
	}
	if a.API != nil && a.API.RuntimeQuotas != nil {
		// Reads of the CLIs' plans outlive the requests that started them; their processes end here.
		a.API.RuntimeQuotas.Close(ctx)
	}
	if a.PluginHost != nil {
		errs = append(errs, a.PluginHost.Stop(ctx))
	}
	if a.DrawingHelper != nil {
		errs = append(errs, a.DrawingHelper.Stop(ctx))
	}
	if a.Tasks != nil {
		errs = append(errs, a.Tasks.Stop(ctx))
	}
	if a.Maintenance != nil {
		errs = append(errs, a.Maintenance.Stop(ctx))
	}
	if a.Folders != nil {
		errs = append(errs, a.Folders.Stop(ctx))
	}
	if a.Conv != nil {
		errs = append(errs, a.Conv.Stop(ctx))
	}
	if a.Executor != nil {
		errs = append(errs, a.Executor.Shutdown(ctx))
	}
	if a.API != nil && a.API.Progress != nil {
		a.API.Progress.Stop()
	}
	if a.API != nil && a.API.Drawings != nil {
		a.API.Drawings.Close(ctx) // after the Agents, who draw too
	}
	if a.readyWritten {
		_ = os.Remove(a.Cfg.ReadyFile)
	}
	a.closeResources()
	a.Log.Info("server stopped")
	return errors.Join(errs...)
}

// restoreInstallFailures restores into the installer the most recent failed install of each CLI version from the run
// records, so the failure reason is still visible after a restart.
func restoreInstallFailures(ctx context.Context, st *store.Store, inst *clitemplate.Installer, templates *clitemplate.Catalog) error {
	results, err := st.LatestCLIInstalls(ctx)
	if err != nil {
		return err
	}
	failures := map[string]string{}
	for _, r := range results {
		if !r.Succeeded {
			failures[r.CLI+"@"+r.Version] = r.Error
		}
	}
	inst.RestoreFailures(failures, templates.All())
	return nil
}

// agentTokens keeps Agent tokens in the database: it stores only digests and records the issuing server instance.
type agentTokens struct {
	st       *store.Store
	instance uuid.UUID
}

func (t agentTokens) IssueAgentToken(ctx context.Context, agentID uuid.UUID) (uuid.UUID, string, error) {
	tok, err := auth.NewToken(auth.AgentPrefix)
	if err != nil {
		return uuid.Nil, "", err
	}
	if err := t.st.InsertAgentToken(ctx, tok.ID, agentID, t.instance, tok.Hash); err != nil {
		return uuid.Nil, "", err
	}
	return tok.ID, tok.Plain, nil
}

func (t agentTokens) RevokeAgentToken(ctx context.Context, id uuid.UUID) error {
	return t.st.RevokeAgentToken(ctx, id)
}

// appHooks hands synchronous Hooks to the plugin service. The plugin service is assembled after the executor and the
// task service; when it is not assembled (tests on a historical schema) plugins are not called.
type appHooks struct{ a *App }

func (h appHooks) Hook(ctx context.Context, kind pluginhost.Kind, event map[string]any, project *uuid.UUID) (pluginhost.Outcome, error) {
	if h.a.Plugins == nil {
		return pluginhost.Outcome{}, nil
	}
	return h.a.Plugins.Hook(ctx, kind, event, project)
}

// retireModelAccounts finishes what migration 26 started when Pi became a CLI the person installs, with its own login and
// configuration: it logs once how many model accounts, model keys and logins and how much models.json text the
// migration removed, and deletes the files they left: each Agent's old Pi directory (with the model credentials written
// for it), and the state folders of the plugin providers' subscription logins under <work root>/platform/ (gone since
// 2026-11-28). Once done there is nothing left to find, so later starts do nothing.
func (a *App) retireModelAccounts(ctx context.Context, platformDir string) error {
	retired, ok, err := a.Store.TakeRetiredModelAccounts(ctx)
	if err != nil {
		return err
	}
	piDirs, err := a.Executor.RemoveRetiredPiDirs()
	if err != nil {
		return fmt.Errorf("delete the old Pi directories of the Agents: %w", err)
	}
	dirs, _ := filepath.Glob(filepath.Join(platformDir, "provider-login-*"))
	dirs = append(dirs, filepath.Join(platformDir, "provider-states"))
	removed := 0
	for _, d := range dirs {
		if _, err := os.Lstat(d); err != nil {
			continue
		}
		if err := os.RemoveAll(d); err != nil {
			return fmt.Errorf("delete the plugin provider state %s: %w", d, err)
		}
		removed++
	}
	if ok {
		a.Log.Info("removed the model accounts and keys Loop Now kept: Pi now uses its own login and configuration, like the other CLIs",
			"projectAccounts", retired.ProjectAccounts, "agentKeys", retired.AgentKeys, "agentLogins", retired.AgentLogins,
			"modelsJson", retired.ModelsJSON, "agentPiFolders", piDirs, "providerStateFolders", removed)
	} else if piDirs > 0 || removed > 0 {
		a.Log.Info("deleted the old Pi folders of Agents and plugin provider state", "agentPiFolders", piDirs, "providerStateFolders", removed)
	}
	return nil
}

// assemblePlugins assembles plugins v2: the install directory is <work root>/platform/plugins/; when a host entry point
// is configured it prepares supervision of the plugin host (started in Serve). The host gets only the few environment
// variables it needs and does not inherit the server's environment (which contains the database address, among other
// things).
func (a *App) assemblePlugins(cfg *config.Config, res *preflight.Resolved, log *slog.Logger) error {
	root := filepath.Join(res.WorkRoot, "platform", "plugins")
	if err := os.MkdirAll(root, 0o700); err != nil {
		return err
	}
	a.Plugins = &plugins.Service{Store: a.Store, Root: root, OfficialDir: cfg.PluginOfficialDir, OfficialMarket: cfg.PluginMarketURL, NodeBin: res.NodeBin, GitBin: res.GitBin,
		APIURL: strings.TrimSuffix(agentURL(a.listener.Addr()), "/agent/v1") + "/api/v1", PlatformVersion: buildinfo.Version(), Log: log}
	if err := a.Plugins.Init(); err != nil {
		return err
	}
	a.API.Plugins = a.Plugins
	if cfg.PluginHostEntry == "" {
		log.Info("no plugin host entry point configured; plugin platform sides do not run", "env", config.EnvPluginHostEntry)
		return nil
	}
	env := append(execenv.Base(root, ""), "PATH="+res.ToolPath, "HOME="+root, "LANG=C.UTF-8", "LOOP_NOW_PLUGINS_ROOT="+root, "LOOP_NOW_API_URL="+a.Plugins.APIURL)
	if tz := os.Getenv("TZ"); tz != "" {
		env = append(env, "TZ="+tz)
	}
	a.PluginHost = pluginhost.New(pluginhost.Options{Command: []string{res.NodeBin, cfg.PluginHostEntry}, Dir: root, Env: env, Store: a.Store,
		Specs: a.Plugins.Specs, Log: log.With("component", "plugin-host")})
	a.Plugins.Host = a.PluginHost
	return nil
}

// newDrawingHelper prepares the program that draws for Agents; it starts with the first request. Like the plugin host it
// has a folder of its own under the work root and little of the server's environment. console has the editor's fonts.
func newDrawingHelper(cfg *config.Config, res *preflight.Resolved, console fs.FS, log *slog.Logger) *drawinghelper.Helper {
	dir := filepath.Join(res.WorkRoot, "platform", "drawing-helper")
	o := drawinghelper.Options{Dir: dir, Env: append(execenv.Base(dir, ""), "HOME="+dir, "LANG=C.UTF-8"), Console: console, Log: log.With("component", "drawing-helper")}
	if cfg.DrawingHelper == "" {
		log.Info("no drawing program configured; Agents cannot draw", "env", config.EnvDrawingHelper)
	} else {
		o.Command = drawinghelper.Command(res.NodeBin, cfg.DrawingHelper)
	}
	return drawinghelper.New(o)
}

// agentURL returns the address of the Agent-only API injected into Pi. Pi and the server run on the same machine: when
// listening on a loopback address, use that address; when listening on all addresses, use 127.0.0.1; when listening on
// a specific address, use that address. The port is the listener's port.
// nativeHost registers Chrome's native messaging helper when LOOP_NOW_BROWSER_NATIVE_HOST asks for it, or when
// `loop-server browser-host install` did before (with this start's address), and returns what GET /browser shows of it.
func nativeHost(cfg *config.Config, server, key string, log *slog.Logger) func() apitypes.BrowserNativeHost {
	home, _ := os.UserHomeDir()
	o := browserhost.Options{DataDir: cfg.DataDir, Helper: cfg.BrowserHostBin, Connection: browserhost.Connection{Server: server, Key: key}, Home: home}
	mode, dirs := cfg.BrowserNativeHost, cfg.BrowserNativeHostDirs
	if mode == config.NativeHostUnset {
		if ok, d := browserhost.Installed(cfg.DataDir); ok {
			mode, dirs = config.NativeHostOn, d
		}
	}
	if mode == config.NativeHostOn || mode == config.NativeHostDirs {
		o.Dirs = dirs
		if st, err := browserhost.Install(o); err != nil {
			log.Warn("Chrome's native messaging helper for the browser extension is not registered", "err", err)
		} else {
			log.Info("registered Chrome's native messaging helper for the browser extension", "browsers", st.Browsers, "dirs", dirs)
		}
	}
	return func() apitypes.BrowserNativeHost {
		st := browserhost.Check(o, server)
		return apitypes.BrowserNativeHost{Installed: st.Installed, Browsers: st.Browsers}
	}
}

func agentURL(addr net.Addr) string {
	host, port := "127.0.0.1", ""
	if ta, ok := addr.(*net.TCPAddr); ok {
		port = strconv.Itoa(ta.Port)
		if !ta.IP.IsUnspecified() && ta.IP != nil {
			host = ta.IP.String()
		}
	}
	return "http://" + net.JoinHostPort(host, port) + "/agent/v1"
}

func (a *App) closeResources() {
	if a.CLIImport != nil {
		budget := a.Cfg.CLIImportRecordTimeout
		if budget <= 0 {
			budget = 5 * time.Second
		}
		ctx, cancel := context.WithTimeout(context.Background(), budget+6*time.Second)
		if a.CLIImport.Close(ctx) != nil {
			a.Log.Warn("cli_import_drain_timeout")
		}
		cancel()
	}
	if a.CLIVerification != nil {
		ctx, cancel := context.WithTimeout(context.Background(), a.CLIVerification.Options.StopGrace+2*a.CLIVerification.Options.RecordTimeout+3*time.Second)
		_ = a.CLIVerification.Close(ctx)
		cancel()
	}

	if a.CLIAuth != nil {
		budget := a.CLIAuth.Options.RecordTimeout + 5*time.Second
		if a.CLIAuth.Coordinator != nil {
			budget += a.CLIAuth.Coordinator.Options.RefreshTimeout + 2*a.CLIAuth.Coordinator.Options.RecordTimeout
		}
		if a.CLIAuth.LarkCoordinator != nil {
			budget += a.CLIAuth.LarkCoordinator.Options.RefreshTimeout + 2*a.CLIAuth.LarkCoordinator.Options.RecordTimeout
		}
		ctx, cancel := context.WithTimeout(context.Background(), budget)
		_ = a.CLIAuth.Close(ctx)
		cancel()
	}

	if a.Tasks != nil {
		timeout := a.Cfg.ShutdownTimeout
		if timeout <= 0 {
			timeout = 15 * time.Second
		}
		ctx, cancel := context.WithTimeout(context.Background(), timeout)
		_ = a.Tasks.Stop(ctx)
		if a.Executor != nil && a.http == nil {
			_ = a.Executor.Shutdown(ctx)
		}
		cancel()
	}
	if a.listener != nil && a.http == nil {
		_ = a.listener.Close() // assembly failed: the listener has not been handed to the HTTP server yet
	}
	if a.extListener != nil && a.external == nil {
		_ = a.extListener.Close()
	}
	if a.Installer != nil {
		budget := a.Cfg.CLIInstallTimeout
		if budget <= 0 {
			budget = 5 * time.Minute
		}
		if a.Cfg.ShutdownTimeout > 0 && a.Cfg.ShutdownTimeout < budget {
			budget = a.Cfg.ShutdownTimeout
		}
		ctx, cancel := context.WithTimeout(context.Background(), budget)
		if e := a.Installer.Close(ctx); e != nil && a.Log != nil {
			a.Log.Warn("shared CLI installs have not settled yet", "errorCode", "installer_drain_timeout")
		}
		cancel()
	}
	if a.Store != nil {
		a.Store.Close()
	}
	_ = a.workLock.Release()
	_ = a.dirLock.Release()
}

// setupTerminal makes the console's terminal: where it cannot run (Windows, root, a console listener other than
// loopback), the switch from the database or LOOP_NOW_TERMINAL, and the desktop app's channel for confirmations.
func (a *App) setupTerminal(ctx context.Context, cfg *config.Config, o Options, log *slog.Logger) error {
	a.Confirmations = &confirmation.Service{Log: log}
	if o.DesktopChannel != nil {
		go a.Confirmations.Serve(o.DesktopChannel)
	}
	unavailable := ""
	host, _, _ := net.SplitHostPort(cfg.ListenAddr)
	switch {
	case !terminal.Supported():
		unavailable = httpapi.TerminalUnsupportedSystem
	case os.Geteuid() == 0:
		unavailable = httpapi.TerminalRoot
	case !config.IsLoopbackHost(host):
		unavailable = httpapi.TerminalNotLoopback
	}
	configOn := cfg.TerminalOn
	if configOn && o.DesktopChannel != nil {
		log.Warn(config.EnvTerminal + " is ignored: the Loop Now app runs this server, so only the person's confirmation turns the terminal on")
		configOn = false
	}
	if unavailable != "" {
		log.Info("the terminal is not available on this server", "reason", unavailable)
	}
	topts := o.Terminal
	topts.Log = log
	topts.OnEvent = a.API.RecordTerminalEvent
	if unavailable != httpapi.TerminalUnsupportedSystem {
		a.Terminals = terminal.New(topts)
	}
	return a.API.SetupTerminal(ctx, httpapi.TerminalSetup{Service: a.Terminals, Confirmations: a.Confirmations, Unavailable: unavailable, ConfigOn: configOn})
}
