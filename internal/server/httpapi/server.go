// Package httpapi implements the console HTTP API (with api/openapi.yaml as the contract) and the SSE event streams.
package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/buildinfo"
	"loop-now/internal/server/agentconfig"
	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/apperr"
	"loop-now/internal/server/browser"
	"loop-now/internal/server/cliauth"
	"loop-now/internal/server/clitemplate"
	"loop-now/internal/server/cliverify"
	"loop-now/internal/server/conversation"
	"loop-now/internal/server/convimport"
	"loop-now/internal/server/coord"
	"loop-now/internal/server/devices"
	"loop-now/internal/server/drawingactions"
	"loop-now/internal/server/drawings"
	"loop-now/internal/server/folders"
	"loop-now/internal/server/inbox"
	"loop-now/internal/server/localmode"
	"loop-now/internal/server/modelcatalog"
	"loop-now/internal/server/pathpicker"
	"loop-now/internal/server/permissions"
	"loop-now/internal/server/pluginhost"
	"loop-now/internal/server/plugins"
	"loop-now/internal/server/progress"
	"loop-now/internal/server/projectaccounts"
	"loop-now/internal/server/relay"
	"loop-now/internal/server/reqid"
	"loop-now/internal/server/runrecord"
	"loop-now/internal/server/runtimes"
	"loop-now/internal/server/store"
	"loop-now/internal/server/tasks"
	"loop-now/internal/server/textgen"
	"loop-now/internal/server/webpicture"
)

// Options are the parameters of the HTTP layer.
type Options struct {
	AllowedHosts   []string
	ConsoleOrigins []string
	// Console answers paths outside the API on the console port (the console's static files); when nil these paths get
	// a 404.
	Console       http.Handler
	SSEKeepalive  time.Duration
	TaskEventPoll time.Duration
	Limits        apitypes.Limits
	Defaults      store.DefaultContext
}

// Server holds the business services.
type Server struct {
	// Runtimes reports whether Agent runtimes are available on this machine; when nil the list is empty.
	Runtimes *runtimes.Checker
	// RuntimeQuotas reads how much of each CLI's plan is left; when nil the list is empty.
	RuntimeQuotas *runtimes.Quotas
	// RefreshLocalModels reads the model lists of the local CLIs again (the models the local Codex lists); GET
	// /runtimes?refresh=true calls it first. nil does nothing.
	RefreshLocalModels func(ctx context.Context)
	// ModelListRead is told when the model providers (provider "") or one provider's models are read, so a local CLI's
	// list that has grown old is read again in the background; it must return at once. nil does nothing.
	ModelListRead func(provider string)
	Plugins       *plugins.Service
	// Hooks is the entry point for synchronous Hooks (plugins.Service); when nil, plugins are not called.
	Hooks              pluginhost.Hooker
	CLIImport          CLIImportController
	CLIVerification    cliverify.Controller
	CLIAuth            *cliauth.Service
	ProjectCredentials *projectaccounts.Service
	O                  Options
	Config             *agentconfig.Service
	Conv               *conversation.Service
	Models             modelcatalog.Reader
	Templates          *clitemplate.Catalog
	Installer          *clitemplate.Installer
	Store              *store.Store
	Coord              *coord.Coord
	Records            *runrecord.Service
	Inbox              *inbox.Service
	Folders            *folders.Service
	LocalMode          *localmode.Service
	// TextGeneration writes with AI (Prompt drafts); when nil nobody writes.
	TextGeneration *textgen.Service
	// PathPicker shows this computer's own dialog to choose a path (POST /path-picks); when nil there is none.
	PathPicker *pathpicker.Picker
	// Devices pairs devices and checks their sessions at the remote door; RemoteAccess runs the remote door. When nil
	// there is no remote door: no device is listed and no pairing code can be made.
	Devices      *devices.Service
	RemoteAccess RemoteAccessController
	// Relay is the Loop Now account and the tunnel for phones; when nil this server cannot sign in or open a tunnel.
	Relay RelayController
	// relayCalls checks the relay's signed calls and remembers their nonces.
	relayCalls relay.Verifier
	// terminal is the console's terminal (SetupTerminal); nil: no terminal.
	terminal *terminalState
	// Browser is the bridge to Loop Now's Chrome extension (the browser tools); nil: no browser.
	Browser *browser.Service
	// Drawings keeps the projects' drawings; nil: no drawings.
	Drawings *drawings.Service
	// Progress keeps the projects' progress drawings; nil: there are none.
	Progress *progress.Service
	// DrawingActions runs the tools Agents draw with; nil: no Agent can draw.
	DrawingActions *drawingactions.Service
	// WebPictures gets the pictures at addresses on the web that avatars are cut out of; the zero value works.
	WebPictures webpicture.Fetcher
	// ConvImport finds conversations of the local CLIs and imports them as Agents; nil leaves the endpoints failing.
	ConvImport *convimport.Service
	// Permissions answers permission requests; nil leaves answering failing.
	Permissions *permissions.Service
	// Instances finds the live process of a running instance (the executor), for the manage operations, which ask in
	// the reply the call comes from; nil: they cannot ask.
	Instances Instances
	Tasks     *tasks.Service
	Log       *slog.Logger
}

// Access is the set of identities a route allows; the zero value is console only, so new routes are not externally open
// by default.
type Access int

const (
	ConsoleOnly        Access = iota // console only (x-access: console in the contract)
	ConsoleAndExternal               // console and external identities (x-access: console-and-external in the contract)
	// LocalOnly is the console at the local door only, the person at this computer (x-access: local): the remote door
	// refuses it even with a device session.
	LocalOnly
	// Pairing is the console, and at the remote door it needs no device session (x-access: pairing).
	Pairing
	// Relay is the Loop Now relay only (x-access: relay): at the remote door, with the relay's signature instead of a
	// device session; the handler checks the signature and refuses every other door.
	Relay
)

// String returns how x-access is written in the contract.
func (a Access) String() string {
	switch a {
	case ConsoleAndExternal:
		return "console-and-external"
	case LocalOnly:
		return "local"
	case Pairing:
		return "pairing"
	case Relay:
		return "relay"
	}
	return "console"
}

// Route is one API route, for comparison by the contract tests.
type Route struct {
	Method  string
	Pattern string // without the /api/v1 or /agent/v1 prefix
	Op      string // operationId in the contract, used by audit records
	Access  Access
	handler func(http.ResponseWriter, *http.Request)
}

// Routes returns all console API routes.
func (s *Server) Routes() []Route {
	return []Route{
		{"PUT", "/agents/{agentId}/message-images/{imageId}", "uploadAgentMessageImage", ConsoleOnly, s.uploadMessageImage},
		{"PUT", "/tasks/{taskId}/nodes/{nodeRunId}/message-images/{imageId}", "uploadTaskNodeMessageImage", ConsoleOnly, s.uploadMessageImage},
		{"GET", "/message-images/{imageId}", "getMessageImage", ConsoleOnly, s.getMessageImage},
		{"GET", "/agent-avatars", "listAgentAvatars", ConsoleOnly, s.listAgentAvatars},
		{"POST", "/agent-avatars/fetch", "fetchAvatarPicture", ConsoleOnly, s.fetchAvatarPicture},
		{"PUT", "/agents/{agentId}/avatar", "putAgentAvatar", ConsoleOnly, s.avatar(s.putAgentAvatar)},
		{"GET", "/agents/{agentId}/avatar/picture", "getAgentAvatarPicture", ConsoleOnly, s.avatar(s.getAgentAvatarPicture)},
		{"PUT", "/agents/{agentId}/avatar/picture", "putAgentAvatarPicture", ConsoleOnly, s.avatar(s.putAgentAvatarPicture)},
		{"GET", "/plugins", "listPlugins", ConsoleAndExternal, s.listPlugins},
		{"POST", "/plugins", "installPlugin", ConsoleAndExternal, s.installPlugin},
		{"POST", "/plugin-previews", "previewPlugin", ConsoleAndExternal, s.previewPlugin},
		{"GET", "/plugin-previews/{previewId}/readme", "getPluginPreviewReadme", ConsoleAndExternal, s.getPluginPreviewReadme},
		{"GET", "/plugins/{pluginId}", "getPlugin", ConsoleAndExternal, s.getPlugin},
		{"GET", "/plugins/{pluginId}/readme", "getPluginReadme", ConsoleAndExternal, s.getPluginReadme},
		{"DELETE", "/plugins/{pluginId}", "uninstallPlugin", ConsoleAndExternal, s.uninstallPlugin},
		{"POST", "/plugins/{pluginId}/update", "updatePlugin", ConsoleAndExternal, s.updatePlugin},
		{"GET", "/plugins/{pluginId}/config", "getPluginConfig", ConsoleAndExternal, s.getPluginConfig},
		{"PUT", "/plugins/{pluginId}/config", "putPluginConfig", ConsoleAndExternal, s.putPluginConfig},
		{"GET", "/plugins/{pluginId}/logs", "listPluginLogs", ConsoleAndExternal, s.listPluginLogs},
		{"GET", "/plugins/{pluginId}/deliveries", "listPluginDeliveries", ConsoleAndExternal, s.listPluginDeliveries},
		{"GET", "/plugins/{pluginId}/state", "listPluginState", ConsoleAndExternal, s.listPluginState},
		{"POST", "/plugins/{pluginId}/actions/{actionId}", "invokePluginAction", ConsoleAndExternal, s.invokePluginAction},
		{"GET", "/plugin-markets", "listPluginMarkets", ConsoleAndExternal, s.listPluginMarkets},
		{"GET", "/plugin-sources/builtin", "listBuiltinPluginSources", ConsoleAndExternal, s.listBuiltinPluginSources},
		{"GET", "/plugin-host", "getPluginHost", ConsoleAndExternal, s.getPluginHost},
		{"POST", "/plugin-host/restart", "restartPluginHost", ConsoleAndExternal, s.restartPluginHost},
		{"GET", "/local-mode-settings", "getLocalModeSettings", ConsoleOnly, s.getLocalModeSettings},
		{"GET", "/runtimes", "listRuntimes", ConsoleOnly, s.listRuntimes},
		{"GET", "/runtime-quotas", "listRuntimeQuotas", ConsoleOnly, s.listRuntimeQuotas},
		{"GET", "/runtime-definitions", "listRuntimeDefinitions", ConsoleOnly, s.listRuntimeDefinitions},
		{"GET", "/acp-commands", "listAcpCommands", ConsoleOnly, s.listACPCommands},
		{"POST", "/acp-commands", "createAcpCommand", ConsoleOnly, s.createACPCommand},
		{"PATCH", "/acp-commands/{commandId}", "updateAcpCommand", ConsoleOnly, s.updateACPCommand},
		{"DELETE", "/acp-commands/{commandId}", "deleteAcpCommand", ConsoleOnly, s.deleteACPCommand},
		{"PATCH", "/local-mode-settings", "updateLocalModeSettings", ConsoleOnly, s.updateLocalModeSettings},
		{"POST", "/conversation-scans", "startConversationScan", ConsoleOnly, s.startConversationScan},
		{"GET", "/conversation-scans/{operationId}", "getConversationScan", ConsoleOnly, s.getConversationScan},
		{"POST", "/conversation-imports", "startConversationImport", ConsoleOnly, s.startConversationImport},
		{"GET", "/permission-settings", "getPermissionSettings", ConsoleOnly, s.getPermissionSettings},
		{"PUT", "/permission-settings", "putPermissionSettings", ConsoleOnly, s.putPermissionSettings},
		{"GET", "/agents/{agentId}/permission-requests", "listPermissionRequests", ConsoleOnly, s.listAgentPermissionRequests},
		{"POST", "/permission-requests/{permissionRequestId}/answer", "answerPermissionRequest", ConsoleOnly, s.answerPermissionRequest},
		{"GET", "/tasks/{taskId}/nodes/{nodeRunId}/permission-requests", "listTaskNodePermissionRequests", ConsoleOnly, s.listTaskNodePermissionRequests},
		{"GET", "/conversation-imports/{operationId}", "getConversationImport", ConsoleOnly, s.getConversationImport},
		{"GET", "/text-generation-settings", "getTextGenerationSettings", ConsoleOnly, s.getTextGenerationSettings},
		{"PUT", "/text-generation-settings", "putTextGenerationSettings", ConsoleOnly, s.putTextGenerationSettings},
		{"POST", "/prompt-drafts", "createPromptDraft", ConsoleOnly, s.createPromptDraft},
		{"POST", "/path-picks", "createPathPick", ConsoleOnly, s.createPathPick},
		{"GET", "/tool-images/{imageId}", "getToolImage", ConsoleOnly, s.getToolImage},
		{"GET", "/browser", "getBrowser", ConsoleOnly, s.getBrowser},
		{"POST", "/browser/stop", "stopBrowser", ConsoleOnly, s.stopBrowser},
		{"DELETE", "/browser/tabs/{tabId}", "closeBrowserTab", ConsoleOnly, s.closeBrowserTab},
		{"POST", "/browser/tabs/{tabId}/take-back", "takeBackBrowserTab", ConsoleOnly, s.takeBackBrowserTab},
		{"DELETE", "/browser/site-grants/{grantId}", "revokeBrowserSiteGrant", ConsoleOnly, s.revokeBrowserSiteGrant},
		{"POST", "/browser/extension-folder/reveal", "revealBrowserExtensionFolder", LocalOnly, s.revealBrowserExtensionFolder},
		{"POST", "/browser/pairing-codes", "createBrowserPairingCode", LocalOnly, s.createBrowserPairingCode},
		{"GET", "/remote-access", "getRemoteAccess", LocalOnly, s.getRemoteAccess},
		{"PUT", "/remote-access", "putRemoteAccess", LocalOnly, s.putRemoteAccess},
		{"POST", "/device-pairings", "createDevicePairing", LocalOnly, s.createDevicePairing},
		{"GET", "/device-pairings/{pairingId}", "getDevicePairing", LocalOnly, s.getDevicePairing},
		{"GET", "/relay-account", "getRelayAccount", LocalOnly, s.getRelayAccount},
		{"DELETE", "/relay-account", "signOutRelayAccount", LocalOnly, s.signOutRelayAccount},
		{"POST", "/relay-account/refresh", "refreshRelayAccount", LocalOnly, s.refreshRelayAccount},
		{"POST", "/relay-account/sign-in", "startRelaySignIn", LocalOnly, s.startRelaySignIn},
		{"DELETE", "/relay-account/sign-in", "cancelRelaySignIn", LocalOnly, s.cancelRelaySignIn},
		{"GET", "/tunnel", "getTunnel", LocalOnly, s.getTunnel},
		{"PUT", "/tunnel", "putTunnel", LocalOnly, s.putTunnel},
		{"DELETE", "/tunnel/address", "releaseTunnelAddress", LocalOnly, s.releaseTunnelAddress},
		{"GET", "/computer", "getComputer", LocalOnly, s.getComputer},
		{"GET", "/work-in-progress", "getWorkInProgress", LocalOnly, s.getWorkInProgress},
		{"PATCH", "/computer", "updateComputer", LocalOnly, s.updateComputer},
		{"GET", "/relay/hosts", "listRelayHosts", ConsoleOnly, s.listRelayHosts},
		{"GET", "/relay/open-link", "getRelayOpenLink", Pairing, s.getRelayOpenLink},
		{"POST", "/relay/pairing-codes", "createRelayPairingCode", Relay, s.createRelayPairingCode},
		{"GET", "/notification-settings", "getNotificationSettings", ConsoleOnly, s.getNotificationSettings},
		{"PUT", "/notification-settings", "putNotificationSettings", ConsoleOnly, s.putNotificationSettings},
		{"POST", "/device-sessions", "createDeviceSession", Pairing, s.createDeviceSession},
		{"GET", "/devices", "listDevices", LocalOnly, s.listDevices},
		{"PATCH", "/devices/{deviceId}", "updateDevice", LocalOnly, s.updateDevice},
		{"DELETE", "/devices/{deviceId}", "deleteDevice", LocalOnly, s.deleteDevice},
		{"PUT", "/devices/{deviceId}/terminal-permission", "putDeviceTerminalPermission", LocalOnly, s.putDeviceTerminalPermission},
		{"GET", "/terminal-access", "getTerminalAccess", ConsoleOnly, s.getTerminalAccess},
		{"GET", "/terminal-settings", "getTerminalSettings", LocalOnly, s.getTerminalSettings},
		{"PUT", "/terminal-settings", "putTerminalSettings", LocalOnly, s.putTerminalSettings},
		{"GET", "/terminal-usage", "listTerminalUsage", LocalOnly, s.listTerminalUsage},
		{"GET", "/terminals", "listTerminals", ConsoleOnly, s.listTerminals},
		{"POST", "/terminals", "createTerminal", ConsoleOnly, s.createTerminal},
		{"PATCH", "/terminals/{terminalId}", "updateTerminal", ConsoleOnly, s.updateTerminal},
		{"DELETE", "/terminals/{terminalId}", "closeTerminal", ConsoleOnly, s.closeTerminal},
		{"GET", "/terminals/{terminalId}/attach", "attachTerminal", ConsoleOnly, s.attachTerminal},
		{"GET", "/drawings", "listDrawings", ConsoleOnly, s.listDrawings},
		{"GET", "/drawings/events", "streamDrawingListEvents", ConsoleOnly, s.streamDrawingList},
		{"POST", "/projects/{projectId}/drawings", "createDrawing", ConsoleOnly, s.createDrawing},
		{"POST", "/projects/{projectId}/progress-drawing", "makeProgressDrawing", ConsoleOnly, s.makeProgressDrawing},
		{"GET", "/drawings/{drawingId}", "getDrawing", ConsoleOnly, s.drawing(s.getDrawing)},
		{"PATCH", "/drawings/{drawingId}", "renameDrawing", ConsoleOnly, s.drawing(s.renameDrawing)},
		{"DELETE", "/drawings/{drawingId}", "deleteDrawing", ConsoleOnly, s.drawing(s.deleteDrawing)},
		{"POST", "/drawings/{drawingId}/undelete", "undeleteDrawing", ConsoleOnly, s.drawing(s.undeleteDrawing)},
		{"POST", "/drawings/{drawingId}/changes", "changeDrawing", ConsoleOnly, s.drawing(s.changeDrawing)},
		{"GET", "/drawings/{drawingId}/events", "streamDrawingEvents", ConsoleOnly, s.drawing(s.streamDrawing)},
		{"GET", "/drawings/{drawingId}/picture.svg", "getDrawingPicture", ConsoleOnly, s.drawing(s.getDrawingPicture)},
		{"GET", "/drawings/{drawingId}/files/{fileId}", "getDrawingFile", ConsoleOnly, s.drawing(s.getDrawingFile)},
		{"PUT", "/drawings/{drawingId}/files/{fileId}", "putDrawingFile", ConsoleOnly, s.drawing(s.putDrawingFile)},
		{"GET", "/drawings/{drawingId}/versions", "listDrawingVersions", ConsoleOnly, s.drawing(s.listDrawingVersions)},
		{"GET", "/drawings/{drawingId}/versions/{versionId}", "getDrawingVersion", ConsoleOnly, s.drawing(s.getDrawingVersion)},
		{"POST", "/drawings/{drawingId}/versions/{versionId}/restore", "restoreDrawingVersion", ConsoleOnly, s.drawing(s.restoreDrawingVersion)},
		{"GET", "/projects/{projectId}/local-directories", "getProjectLocalDirectories", ConsoleOnly, s.getProjectLocalDirectories},
		{"GET", "/projects/{projectId}/local-directories/raw/{path...}", "getProjectLocalDirectoryRawFile", ConsoleOnly, s.rawFile(s.projectLocalFile)},
		{"PUT", "/projects/{projectId}/local-directories", "putProjectLocalDirectories", ConsoleOnly, s.putProjectLocalDirectories},
		{"GET", "/agents/{agentId}/local-directories", "getAgentLocalDirectories", ConsoleOnly, s.getAgentLocalDirectories},
		{"PUT", "/agents/{agentId}/local-directories", "putAgentLocalDirectories", ConsoleOnly, s.putAgentLocalDirectories},
		{"GET", "/plugin-settings", "getPluginSettings", ConsoleAndExternal, s.getPluginSettings},
		{"PUT", "/plugin-settings", "putPluginSettings", ConsoleAndExternal, s.putPluginSettings},
		{"GET", "/projects/{projectId}/plugins", "listProjectPlugins", ConsoleAndExternal, s.listProjectPlugins},
		{"PUT", "/projects/{projectId}/plugins/{pluginId}", "putProjectPlugin", ConsoleAndExternal, s.putProjectPlugin},
		{"GET", "/projects/{projectId}/plugins/{pluginId}/accounts", "listPluginAccounts", ConsoleAndExternal, s.listPluginAccounts},
		{"POST", "/projects/{projectId}/plugins/{pluginId}/accounts", "createPluginAccount", ConsoleAndExternal, s.createPluginAccount},
		{"PUT", "/projects/{projectId}/plugins/{pluginId}/accounts/{accountId}", "updatePluginAccount", ConsoleAndExternal, s.updatePluginAccount},
		{"DELETE", "/projects/{projectId}/plugins/{pluginId}/accounts/{accountId}", "deletePluginAccount", ConsoleAndExternal, s.deletePluginAccount},
		{"GET", "/agents/{agentId}/commands", "listAgentCommands", ConsoleOnly, s.listAgentCommands},

		{"POST", "/projects/{projectId}/cli-credential-import/scans", "scanProjectCLICredentialImports", ConsoleOnly, s.scanProjectCLICredentialImports},
		{"POST", "/projects/{projectId}/cli-credential-import/imports", "startProjectCLICredentialImport", ConsoleOnly, s.startProjectCLICredentialImport},
		{"GET", "/projects/{projectId}/cli-credential-import/imports/{operationId}", "getProjectCLICredentialImport", ConsoleOnly, s.getProjectCLICredentialImport},
		{"POST", "/projects/{projectId}/cli-credential-import/imports/{operationId}/cancel", "cancelProjectCLICredentialImport", ConsoleOnly, s.cancelProjectCLICredentialImport},

		{"GET", "/projects/{projectId}/credential-accounts/{accountId}/verification-operations", "getProjectCLIVerificationState", ConsoleAndExternal, s.getProjectCLIVerificationState},
		{"POST", "/projects/{projectId}/credential-accounts/{accountId}/verification-operations", "startProjectCLIVerification", ConsoleAndExternal, s.startProjectCLIVerification},
		{"GET", "/projects/{projectId}/credential-accounts/{accountId}/verification-operations/{operationId}", "getProjectCLIVerificationOperation", ConsoleAndExternal, s.getProjectCLIVerificationOperation},
		{"POST", "/projects/{projectId}/credential-accounts/{accountId}/verification-operations/{operationId}/cancel", "cancelProjectCLIVerificationOperation", ConsoleAndExternal, s.cancelProjectCLIVerificationOperation},
		{"GET", "/projects/{projectId}/credential-accounts", "listProjectCredentialAccounts", ConsoleAndExternal, s.listProjectCredentialAccounts},
		{"POST", "/projects/{projectId}/credential-accounts", "createProjectCredentialAccount", ConsoleAndExternal, s.createProjectCredentialAccount},
		{"GET", "/projects/{projectId}/credential-accounts/{accountId}", "getProjectCredentialAccount", ConsoleAndExternal, s.getProjectCredentialAccount},
		{"PATCH", "/projects/{projectId}/credential-accounts/{accountId}", "renameProjectCredentialAccount", ConsoleAndExternal, s.renameProjectCredentialAccount},
		{"DELETE", "/projects/{projectId}/credential-accounts/{accountId}", "deleteProjectCredentialAccount", ConsoleAndExternal, s.deleteProjectCredentialAccount},
		{"PUT", "/projects/{projectId}/credential-accounts/{accountId}/credential", "replaceProjectCredentialAccount", ConsoleAndExternal, s.replaceProjectCredentialAccount},
		{"GET", "/projects/{projectId}/credential-account-impact", "getProjectCredentialAccountImpact", ConsoleAndExternal, s.getProjectCredentialAccountImpact},
		{"GET", "/agents/{agentId}/db-connections/{cli}", "getAgentDBConnections", ConsoleAndExternal, s.getAgentDBConnections},
		{"PUT", "/agents/{agentId}/db-connections/{cli}", "putAgentDBConnections", ConsoleAndExternal, s.putAgentDBConnections},
		{"DELETE", "/agents/{agentId}/db-connections/{cli}", "deleteAgentDBConnections", ConsoleAndExternal, s.deleteAgentDBConnections},
		{"GET", "/agents/{agentId}/credential-selections", "getAgentCredentialSelections", ConsoleAndExternal, s.getAgentCredentialSelections},
		{"PUT", "/agents/{agentId}/credential-selections", "putAgentCredentialSelection", ConsoleAndExternal, s.putAgentCredentialSelection},
		{"POST", "/projects/{projectId}/cli-auth/operations", "startProjectCLIAuthOperation", ConsoleAndExternal, s.startProjectCLIAuthOperation},
		{"GET", "/projects/{projectId}/cli-auth/operations", "listProjectCLIAuthOperations", ConsoleAndExternal, s.listProjectCLIAuthOperations},
		{"GET", "/projects/{projectId}/cli-auth/operations/{operationId}", "getProjectCLIAuthOperation", ConsoleAndExternal, s.getProjectCLIAuthOperation},
		{"POST", "/projects/{projectId}/cli-auth/operations/{operationId}/cancel", "cancelProjectCLIAuthOperation", ConsoleAndExternal, s.cancelProjectCLIAuthOperation},
		{"GET", "/projects/{projectId}/prompt", "getProjectPrompt", ConsoleOnly, s.getProjectPrompt},
		{"PUT", "/projects/{projectId}/prompt", "putProjectPrompt", ConsoleOnly, s.putProjectPrompt},
		{"GET", "/tasks/{taskId}", "getTask", ConsoleOnly, s.getTask},
		{"GET", "/tasks/{taskId}/nodes/{nodeRunId}", "getTaskNodeRun", ConsoleOnly, s.getTaskNode},
		{"GET", "/tasks/{taskId}/nodes/{nodeRunId}/messages", "listTaskNodeMessages", ConsoleOnly, s.listTaskNodeMessages},
		{"GET", "/tasks/{taskId}/nodes/{nodeRunId}/folder", "getTaskNodeFolder", ConsoleOnly, s.folderLocation(s.taskNodeFolder)},
		{"GET", "/tasks/{taskId}/nodes/{nodeRunId}/folder/content", "getTaskNodeFolderFileContent", ConsoleOnly, s.downloadFolderFile(s.taskNodeFolder)},
		{"GET", "/tasks/{taskId}/nodes/{nodeRunId}/folder/raw/{path...}", "getTaskNodeFolderRawFile", ConsoleOnly, s.rawFolderFile(s.taskNodeFolder)},
		{"GET", "/tasks/{taskId}/nodes/{nodeRunId}/workspace", "getTaskNodeWorkspace", ConsoleOnly, s.folderLocation(s.taskNodeWorkspace)},
		{"GET", "/tasks/{taskId}/nodes/{nodeRunId}/workspace/content", "getTaskNodeWorkspaceFileContent", ConsoleOnly, s.downloadFolderFile(s.taskNodeWorkspace)},
		{"GET", "/tasks/{taskId}/nodes/{nodeRunId}/workspace/raw/{path...}", "getTaskNodeWorkspaceRawFile", ConsoleOnly, s.rawFolderFile(s.taskNodeWorkspace)},
		{"GET", "/tasks/{taskId}/nodes/{nodeRunId}/message-capability", "getTaskNodeMessageCapability", ConsoleOnly, s.getTaskNodeMessageCapability},
		{"POST", "/tasks/{taskId}/nodes/{nodeRunId}/messages", "sendTaskNodeMessage", ConsoleOnly, s.sendTaskNodeMessage},
		{"POST", "/tasks/{taskId}/nodes/{nodeRunId}/inbox-messages", "sendTaskNodeInboxMessage", ConsoleOnly, s.sendTaskNodeInboxMessage},
		{"GET", "/tasks/{taskId}/nodes/{nodeRunId}/inbox-messages", "listTaskNodeInboxMessages", ConsoleOnly, s.listTaskNodeInboxMessages},
		{"POST", "/tasks/{taskId}/nodes/{nodeRunId}/inbox-messages/{messageId}/promote-to-interrupt", "promoteTaskNodeInboxMessage", ConsoleOnly, s.nodeQueueAction("messageId", s.Tasks.PromoteNodeInboxMessage)},
		{"POST", "/tasks/{taskId}/nodes/{nodeRunId}/inbox-messages/{messageId}/cancel", "cancelTaskNodeInboxMessage", ConsoleOnly, s.nodeQueueAction("messageId", s.Tasks.CancelNodeQueueMessage)},
		{"POST", "/tasks/{taskId}/nodes/{nodeRunId}/runs/{runId}/stop", "stopTaskNodeRun", ConsoleOnly, s.nodeQueueAction("runId", s.Tasks.StopNodeRun)},
		{"GET", "/tasks/{taskId}/nodes/{nodeRunId}/background-tasks", "listTaskNodeBackgroundTasks", ConsoleOnly, s.listTaskNodeBackgroundTasks},
		{"GET", "/tasks/{taskId}/nodes/{nodeRunId}/call-stats", "getTaskNodeCallStats", ConsoleOnly, s.getTaskNodeCallStats},
		{"POST", "/tasks/{taskId}/nodes/{nodeRunId}/background-tasks/{backgroundTaskId}/stop", "stopTaskNodeBackgroundTask", ConsoleOnly, s.stopTaskNodeBackgroundTask(false)},
		{"POST", "/tasks/{taskId}/nodes/{nodeRunId}/background-tasks/stop", "stopAllTaskNodeBackgroundTasks", ConsoleOnly, s.stopTaskNodeBackgroundTask(true)},
		{"GET", "/tasks/{taskId}/nodes/{nodeRunId}/queue", "getTaskNodeQueue", ConsoleOnly, s.getTaskNodeQueue},
		{"GET", "/tasks/{taskId}/nodes/{nodeRunId}/inbox-actions/{actionId}", "getTaskNodeInboxAction", ConsoleOnly, s.getTaskNodeInboxAction},
		{"GET", "/tasks/{taskId}/nodes/{nodeRunId}/runs/{runId}/timeline", "getTaskNodeRunTimeline", ConsoleOnly, s.getTaskNodeRunTimeline},
		{"POST", "/tasks/{taskId}/retry", "retryTask", ConsoleOnly, s.retryTask},
		{"POST", "/tasks/{taskId}/lark-account-switches", "switchTaskLarkAccount", ConsoleOnly, s.switchTaskLarkAccount},
		{"GET", "/tasks/{taskId}/lark-account-switches/{actionId}", "getTaskLarkAccountSwitch", ConsoleOnly, s.getTaskLarkAccountSwitch},
		{"POST", "/tasks/{taskId}/cancel", "cancelTask", ConsoleOnly, s.cancelTask},
		{"POST", "/tasks/{taskId}/workspace/remove", "removeTaskWorkspace", ConsoleOnly, s.removeTaskWorkspace},
		{"GET", "/tasks/{taskId}/artifacts/{artifactId}", "downloadTaskArtifact", ConsoleOnly, s.downloadTaskArtifact},

		{"GET", "/tasks", "listTasks", ConsoleOnly, s.listTasks},
		{"GET", "/projects/{projectId}/tasks", "listProjectTasks", ConsoleOnly, s.listProjectTasks},
		{"GET", "/projects/{projectId}/tasks/counts", "countProjectTasks", ConsoleOnly, s.countProjectTasks},
		{"GET", "/projects/{projectId}/tasks/events", "streamProjectTaskEvents", ConsoleOnly, s.streamProjectTaskEvents},
		{"GET", "/tasks/{taskId}/events", "streamTaskEvents", ConsoleOnly, s.streamTaskEvents},

		{"GET", "/context", "getContext", ConsoleAndExternal, s.getContext},
		{"GET", "/health", "getHealth", ConsoleAndExternal, s.getHealth},
		{"GET", "/model-providers", "listModelProviders", ConsoleAndExternal, s.listModelProviders},
		{"GET", "/model-providers/{providerId}/models", "listModels", ConsoleAndExternal, s.listModels},
		{"GET", "/cli-templates", "listCliTemplates", ConsoleAndExternal, s.listCliTemplates},
		{"GET", "/projects", "listProjects", ConsoleAndExternal, s.listProjects},
		{"POST", "/projects", "createProject", ConsoleAndExternal, s.createProject},
		{"PUT", "/projects/order", "setProjectOrder", ConsoleOnly, s.setProjectOrder},
		{"GET", "/projects/{projectId}", "getProject", ConsoleAndExternal, s.getProject},
		{"PATCH", "/projects/{projectId}", "updateProject", ConsoleAndExternal, s.updateProject},
		{"DELETE", "/projects/{projectId}", "deleteProject", ConsoleAndExternal, s.deleteProject},
		{"PUT", "/projects/{projectId}/manager", "setProjectManager", ConsoleAndExternal, s.setProjectManager},
		{"DELETE", "/projects/{projectId}/manager", "clearProjectManager", ConsoleAndExternal, s.clearProjectManager},
		{"GET", "/projects/{projectId}/agents", "listProjectAgents", ConsoleAndExternal, s.listProjectAgents},
		{"POST", "/projects/{projectId}/agents", "createProjectAgent", ConsoleAndExternal, s.createProjectAgent},
		{"PUT", "/projects/{projectId}/agents/order", "setProjectAgentOrder", ConsoleOnly, s.setProjectAgentOrder},
		{"GET", "/platform/agents", "listPlatformAgents", ConsoleAndExternal, s.listPlatformAgents},
		{"POST", "/platform/agents", "createPlatformAgent", ConsoleAndExternal, s.createPlatformAgent},
		{"PUT", "/platform/agents/order", "setPlatformAgentOrder", ConsoleOnly, s.setPlatformAgentOrder},
		{"GET", "/agents/{agentId}", "getAgent", ConsoleAndExternal, s.getAgent},
		{"PATCH", "/agents/{agentId}", "updateAgent", ConsoleAndExternal, s.updateAgent},
		{"DELETE", "/agents/{agentId}", "deleteAgent", ConsoleAndExternal, s.deleteAgent},
		{"GET", "/agents/{agentId}/folder", "getAgentFolder", ConsoleOnly, s.folderLocation(s.agentFolder)},
		{"GET", "/agents/{agentId}/folder/entries", "listAgentFolderEntries", ConsoleOnly, s.listFolder(s.agentFolder)},
		{"DELETE", "/agents/{agentId}/folder/entries", "deleteAgentFolderEntry", ConsoleOnly, s.deleteFolderEntry(s.agentFolder)},
		{"GET", "/agents/{agentId}/folder/content", "getAgentFolderFileContent", ConsoleOnly, s.downloadFolderFile(s.agentFolder)},
		{"PUT", "/agents/{agentId}/folder/content", "putAgentFolderFileContent", ConsoleOnly, s.putFolderFile(s.agentFolder)},
		{"GET", "/agents/{agentId}/folder/raw/{path...}", "getAgentFolderRawFile", ConsoleOnly, s.rawFolderFile(s.agentFolder)},
		{"POST", "/agents/{agentId}/folder/directories", "createAgentFolderDirectory", ConsoleOnly, s.mkdirFolder(s.agentFolder)},
		{"POST", "/agents/{agentId}/folder/move", "moveAgentFolderEntry", ConsoleOnly, s.moveFolderEntry(s.agentFolder)},
		{"GET", "/agents/{agentId}/folder/git-pulls", "listAgentFolderGitPulls", ConsoleOnly, s.listGitPulls},
		{"POST", "/agents/{agentId}/folder/git-pulls", "startAgentFolderGitPull", ConsoleOnly, s.startGitPull},
		{"GET", "/agents/{agentId}/folder/git-pulls/{operationId}", "getAgentFolderGitPull", ConsoleOnly, s.getGitPull},
		{"GET", "/agents/{agentId}/working-folder", "getAgentWorkingFolder", ConsoleOnly, s.folderLocation(s.agentWorkingFolder)},
		{"GET", "/agents/{agentId}/working-folder/content", "getAgentWorkingFolderFileContent", ConsoleOnly, s.downloadFolderFile(s.agentWorkingFolder)},
		{"GET", "/agents/{agentId}/working-folder/raw/{path...}", "getAgentWorkingFolderRawFile", ConsoleOnly, s.rawFolderFile(s.agentWorkingFolder)},
		{"GET", "/projects/{projectId}/context-folder", "getProjectContextFolder", ConsoleOnly, s.folderLocation(s.projectContextFolder)},
		{"GET", "/projects/{projectId}/context-folder/raw/{path...}", "getProjectContextFolderRawFile", ConsoleOnly, s.rawFolderFile(readOnly(s.projectContextFolder))},
		{"GET", "/projects/{projectId}/context-folder/entries", "listProjectContextFolderEntries", ConsoleOnly, s.listFolder(s.projectContextFolder)},
		{"DELETE", "/projects/{projectId}/context-folder/entries", "deleteProjectContextFolderEntry", ConsoleOnly, s.deleteFolderEntry(s.projectContextFolder)},
		{"GET", "/projects/{projectId}/context-folder/content", "getProjectContextFolderFileContent", ConsoleOnly, s.downloadFolderFile(s.projectContextFolder)},
		{"PUT", "/projects/{projectId}/context-folder/content", "putProjectContextFolderFileContent", ConsoleOnly, s.putFolderFile(s.projectContextFolder)},
		{"POST", "/projects/{projectId}/context-folder/directories", "createProjectContextFolderDirectory", ConsoleOnly, s.mkdirFolder(s.projectContextFolder)},
		{"POST", "/projects/{projectId}/context-folder/move", "moveProjectContextFolderEntry", ConsoleOnly, s.moveFolderEntry(s.projectContextFolder)},
		{"GET", "/context-folder", "getGlobalContextFolder", ConsoleOnly, s.folderLocation(s.globalContextFolder)},
		{"GET", "/context-folder/raw/{path...}", "getGlobalContextFolderRawFile", ConsoleOnly, s.rawFolderFile(readOnly(s.globalContextFolder))},
		{"GET", "/context-folder/entries", "listGlobalContextFolderEntries", ConsoleOnly, s.listFolder(s.globalContextFolder)},
		{"DELETE", "/context-folder/entries", "deleteGlobalContextFolderEntry", ConsoleOnly, s.deleteFolderEntry(s.globalContextFolder)},
		{"GET", "/context-folder/content", "getGlobalContextFolderFileContent", ConsoleOnly, s.downloadFolderFile(s.globalContextFolder)},
		{"PUT", "/context-folder/content", "putGlobalContextFolderFileContent", ConsoleOnly, s.putFolderFile(s.globalContextFolder)},
		{"POST", "/context-folder/directories", "createGlobalContextFolderDirectory", ConsoleOnly, s.mkdirFolder(s.globalContextFolder)},
		{"POST", "/context-folder/move", "moveGlobalContextFolderEntry", ConsoleOnly, s.moveFolderEntry(s.globalContextFolder)},
		{"PUT", "/agents/{agentId}/clis/{cli}", "addAgentCli", ConsoleAndExternal, s.addAgentCli},
		{"DELETE", "/agents/{agentId}/clis/{cli}", "removeAgentCli", ConsoleAndExternal, s.removeAgentCli},
		{"PUT", "/agents/{agentId}/clis/{cli}/credential", "putCliCredential", ConsoleAndExternal, s.putCliCredential},
		{"DELETE", "/agents/{agentId}/clis/{cli}/credential", "deleteCliCredential", ConsoleAndExternal, s.deleteCliCredential},
		{"GET", "/skills", "listSkillTemplates", ConsoleAndExternal, s.listSkillTemplates},
		{"POST", "/skills", "createSkillTemplate", ConsoleAndExternal, s.createSkillTemplate},
		{"GET", "/skills/{skillId}", "getSkillTemplate", ConsoleAndExternal, s.getSkillTemplate},
		{"PUT", "/skills/{skillId}", "replaceSkillTemplate", ConsoleAndExternal, s.replaceSkillTemplate},
		{"DELETE", "/skills/{skillId}", "deleteSkillTemplate", ConsoleAndExternal, s.deleteSkillTemplate},
		{"PUT", "/skills/{skillId}/skill-md", "updateSkillTemplateMarkdown", ConsoleAndExternal, s.updateSkillTemplateMarkdown},
		{"GET", "/agents/{agentId}/skills", "listAgentSkills", ConsoleAndExternal, s.listAgentSkills},
		{"POST", "/agents/{agentId}/skills", "addAgentSkill", ConsoleAndExternal, s.addAgentSkill},
		{"GET", "/agents/{agentId}/skills/{agentSkillId}", "getAgentSkill", ConsoleAndExternal, s.getAgentSkill},
		{"DELETE", "/agents/{agentId}/skills/{agentSkillId}", "removeAgentSkill", ConsoleAndExternal, s.removeAgentSkill},
		{"PUT", "/agents/{agentId}/skills/{agentSkillId}/skill-md", "updateAgentSkillMarkdown", ConsoleAndExternal, s.updateAgentSkillMarkdown},
		{"POST", "/agents/{agentId}/skills/{agentSkillId}/recopy", "recopyAgentSkill", ConsoleAndExternal, s.recopyAgentSkill},
		{"GET", "/agents/{agentId}/messages", "listMessages", ConsoleAndExternal, s.listMessages},
		{"POST", "/agents/{agentId}/messages", "sendMessage", ConsoleOnly, s.sendMessage},
		{"GET", "/agents/{agentId}/queue", "getAgentQueue", ConsoleOnly, s.getAgentQueue},
		{"POST", "/agents/{agentId}/runs/{runId}/promote-to-interrupt", "promoteRunToInterrupt", ConsoleOnly, s.queueAction("runId", s.Conv.PromoteToInterrupt)},
		{"POST", "/agents/{agentId}/runs/{runId}/cancel", "cancelQueuedRun", ConsoleOnly, s.queueAction("runId", s.Conv.CancelRun)},
		{"POST", "/agents/{agentId}/runs/{runId}/stop", "stopRun", ConsoleOnly, s.queueAction("runId", s.Conv.StopRun)},
		{"POST", "/agents/{agentId}/background-tasks/{backgroundTaskId}/stop", "stopBackgroundTask", ConsoleOnly, s.stopBackgroundTask(false)},
		{"POST", "/agents/{agentId}/background-tasks/stop", "stopAllBackgroundTasks", ConsoleOnly, s.stopBackgroundTask(true)},
		{"POST", "/agents/{agentId}/inbox-messages/{messageId}/promote-to-interrupt", "promoteAgentInboxMessage", ConsoleOnly, s.queueAction("messageId", s.Conv.PromoteInboxMessage)},
		{"POST", "/agents/{agentId}/inbox-messages/{messageId}/cancel", "cancelAgentInboxMessage", ConsoleOnly, s.queueAction("messageId", s.Conv.CancelInboxMessage)},
		{"GET", "/agents/{agentId}/status", "getAgentStatus", ConsoleAndExternal, s.getAgentStatus},
		{"POST", "/agents/{agentId}/session/reset", "resetSession", ConsoleAndExternal, s.resetSession},
		{"POST", "/agents/{agentId}/seen", "markAgentSeen", ConsoleOnly, s.markAgentSeen},
		{"GET", "/agents/{agentId}/session/export", "exportAgentSession", ConsoleOnly, s.exportSession},
		{"GET", "/agents/{agentId}/events", "streamAgentEvents", ConsoleOnly, s.streamEvents},
		{"GET", "/agents/{agentId}/runs/{runId}/timeline", "getRunTimeline", ConsoleAndExternal, s.getRunTimeline},
		{"GET", "/agents/{agentId}/call-stats", "getAgentCallStats", ConsoleOnly, s.getAgentCallStats},
		{"GET", "/overview/events", "streamOverviewEvents", ConsoleOnly, s.streamOverview},
		{"GET", "/usage", "getUsage", ConsoleAndExternal, s.getUsage},
		{"GET", "/anomalies", "listAnomalies", ConsoleAndExternal, s.listAnomalies},
		{"GET", "/stats", "getStats", ConsoleOnly, s.getStats},
		{"GET", "/whoami", "getWhoami", ConsoleAndExternal, s.whoami},
		{"GET", "/agents", "findAgents", ConsoleAndExternal, s.findAgents},
		{"GET", "/inbox/messages", "listInboxMessages", ConsoleAndExternal, s.listInbox},
		{"POST", "/inbox/messages", "sendInboxMessage", ConsoleAndExternal, s.sendInbox},
		{"POST", "/inbox/messages/{messageId}/read", "readInboxMessage", ConsoleAndExternal, s.readInbox},
		{"POST", "/inbox/messages/{messageId}/reply", "replyInboxMessage", ConsoleAndExternal, s.replyInbox},
		{"GET", "/inbox/threads", "listInboxThreads", ConsoleAndExternal, s.listThreads},
		{"GET", "/inbox/threads/{threadId}", "getInboxThread", ConsoleAndExternal, s.getThread},
		{"POST", "/inbox/threads/{threadId}/read", "readInboxThread", ConsoleAndExternal, s.readThread},
		{"GET", "/inbox/pending", "getInboxPending", ConsoleOnly, s.getInboxPending},
		{"GET", "/inbox/events", "streamInboxEvents", ConsoleOnly, s.streamInbox},
		{"GET", "/events", "streamMultiplexedEvents", ConsoleOnly, s.streamMultiplexed},
		{"GET", "/agents/{agentId}/inbox", "listAgentInbox", ConsoleOnly, s.listAgentInbox},
		{"GET", "/agents/{agentId}/console-messages", "listAgentConsoleMessages", ConsoleOnly, s.listAgentConsoleMessages},
		{"GET", "/agents/{agentId}/inbox/{messageId}", "getAgentInboxMessage", ConsoleOnly, s.getAgentInboxMessage},
		{"GET", "/external-identities", "listExternalIdentities", ConsoleOnly, s.listIdentities},
		{"POST", "/external-identities", "createExternalIdentity", ConsoleOnly, s.createIdentity},
		{"GET", "/external-identities/{identityId}", "getExternalIdentity", ConsoleOnly, s.getIdentity},
		{"DELETE", "/external-identities/{identityId}", "deleteExternalIdentity", ConsoleOnly, s.deleteIdentity},
		{"PUT", "/external-identities/{identityId}/manager", "setExternalIdentityManager", ConsoleOnly, s.setIdentityManager},
		{"GET", "/external-identities/{identityId}/tokens", "listExternalTokens", ConsoleOnly, s.listTokens},
		{"POST", "/external-identities/{identityId}/tokens", "issueExternalToken", ConsoleOnly, s.issueToken},
		{"DELETE", "/external-identities/{identityId}/tokens/{tokenId}", "revokeExternalToken", ConsoleOnly, s.revokeToken},
		{"GET", "/external-identities/{identityId}/inbox", "listExternalIdentityInbox", ConsoleOnly, s.listIdentityInbox},
		{"GET", "/external-identities/{identityId}/inbox/{messageId}", "getExternalIdentityInboxMessage", ConsoleOnly, s.getIdentityInboxMessage},
	}
}

// AgentRoutes returns the routes of the Agent-only API (/agent/v1), whose contract is api/agent-openapi.yaml. The
// handlers are the same as for the console endpoints of the same name; the current identity is determined by the Agent
// token.
func (s *Server) AgentRoutes() []Route {
	return []Route{
		{"GET", "/agents/status", "getProjectAgentStatus", ConsoleOnly, s.getProjectAgentStatus},
		{"GET", "/projects", "listPlatformProjects", ConsoleOnly, s.listPlatformProjects},
		{"POST", "/projects", "createManagedProject", ConsoleOnly, s.createManagedProject},
		{"GET", "/projects/{projectId}", "getManagedProject", ConsoleOnly, s.getManagedProject},
		{"PATCH", "/projects/{projectId}", "renameManagedProject", ConsoleOnly, s.renameManagedProject},
		{"DELETE", "/projects/{projectId}", "deleteManagedProject", ConsoleOnly, s.deleteManagedProject},
		{"PUT", "/projects/{projectId}/manager", "setManagedProjectManager", ConsoleOnly, s.setManagedProjectManager},
		{"DELETE", "/projects/{projectId}/manager", "clearManagedProjectManager", ConsoleOnly, s.clearManagedProjectManager},
		{"GET", "/projects/{projectId}/agents", "listManagedProjectAgents", ConsoleOnly, s.listManagedProjectAgents},
		{"POST", "/projects/{projectId}/agents", "createManagedProjectAgent", ConsoleOnly, s.createManagedProjectAgent},
		{"GET", "/platform/agents", "listManagedPlatformAgents", ConsoleOnly, s.listManagedPlatformAgents},
		{"POST", "/platform/agents", "createManagedPlatformAgent", ConsoleOnly, s.createManagedPlatformAgent},
		{"GET", "/agents", "findManagedAgents", ConsoleOnly, s.findManagedAgents},
		{"GET", "/agents/{agentId}", "getManagedAgent", ConsoleOnly, s.getManagedAgent},
		{"PATCH", "/agents/{agentId}", "updateManagedAgent", ConsoleOnly, s.updateManagedAgent},
		{"DELETE", "/agents/{agentId}", "deleteManagedAgent", ConsoleOnly, s.deleteManagedAgent},
		{"POST", "/sleep", "requestSleep", ConsoleOnly, s.requestSleep},
		{"GET", "/sleep", "getSleepState", ConsoleOnly, s.getSleepState},
		{"GET", "/tasks", "listManagerTasks", ConsoleOnly, s.listManagerTasks},
		{"GET", "/tasks/agents", "listTaskAgents", ConsoleOnly, s.listTaskAgents},
		{"GET", "/tasks/{taskId}", "getTask", ConsoleOnly, s.getTask},
		{"GET", "/tasks/{taskId}/nodes/{nodeRunId}", "getTaskNodeRun", ConsoleOnly, s.getTaskNode},
		{"GET", "/tasks/{taskId}/nodes/{nodeRunId}/messages", "listTaskNodeMessages", ConsoleOnly, s.listTaskNodeMessages},
		{"POST", "/tasks/{taskId}/retry", "retryTask", ConsoleOnly, s.retryTask},
		{"POST", "/tasks/{taskId}/cancel", "cancelTask", ConsoleOnly, s.cancelTask},
		{"GET", "/tasks/{taskId}/artifacts/{artifactId}", "downloadTaskArtifact", ConsoleOnly, s.downloadTaskArtifact},

		{"POST", "/tasks", "createTask", ConsoleOnly, s.createTask},
		{"GET", "/tasks/current", "getCurrentTask", ConsoleOnly, s.getCurrentTask},
		{"POST", "/tasks/{taskId}/nodes/{nodeRunId}/submit", "submitTaskNode", ConsoleOnly, s.submitTaskNode},
		{"POST", "/tasks/{taskId}/nodes/{nodeRunId}/fail", "failTaskNode", ConsoleOnly, s.failTaskNode},
		{"POST", "/tasks/{taskId}/artifacts", "publishTaskArtifact", ConsoleOnly, s.publishTaskArtifact},

		{"GET", "/whoami", "getWhoami", ConsoleOnly, s.whoami},
		{"GET", "/conversation", "readConversation", ConsoleOnly, s.readConversation},
		{"POST", "/browser/actions", "runBrowserAction", ConsoleOnly, s.runBrowserAction},
		{"POST", "/drawings/actions", "runDrawingAction", ConsoleOnly, s.runDrawingAction},
		{"GET", "/progress", "getProgress", ConsoleOnly, s.progress(s.getProgress)},
		{"PATCH", "/progress", "changeProgress", ConsoleOnly, s.progress(s.changeProgress)},
		{"GET", "/inbox/messages", "listInboxMessages", ConsoleOnly, s.listInbox},
		{"POST", "/inbox/messages", "sendInboxMessage", ConsoleOnly, s.sendInbox},
		{"POST", "/inbox/messages/{messageId}/read", "readInboxMessage", ConsoleOnly, s.readInbox},
		{"POST", "/inbox/messages/{messageId}/reply", "replyInboxMessage", ConsoleOnly, s.replyInbox},
		{"GET", "/inbox/threads/{threadId}", "getInboxThread", ConsoleOnly, s.getThread},
		{"POST", "/inbox/threads/{threadId}/read", "readInboxThread", ConsoleOnly, s.readThread},
	}
}

// Handler returns the handler for the loopback listener: the console API /api/v1, the Agent-only API /agent/v1, and
// every other path goes to the console's static files.
func (s *Server) Handler() http.Handler {
	root := http.NewServeMux()
	root.Handle("/api/v1/", rawHeaders(s.cors(s.consoleAuth(s.newMux("/api/v1", s.Routes())))))
	ingress := s.cors(s.consoleAuth(s.pluginIngress("console")))
	root.Handle("/api/v1/plugins/{pluginId}/http", ingress)
	root.Handle("/api/v1/plugins/{pluginId}/http/{path...}", ingress)
	root.Handle("/agent/v1/", s.agentAuth(s.newMux("/agent/v1", s.AgentRoutes())))
	root.HandleFunc("GET /healthz", s.getHealth)
	// Loop Now's Chrome extension connects here (a WebSocket, with its own Origin and key check); only on this
	// computer's own door.
	root.HandleFunc("GET "+browser.ConnectPath, func(w http.ResponseWriter, r *http.Request) {
		if s.Browser == nil {
			http.NotFound(w, r)
			return
		}
		s.Browser.ServeExtension(w, r)
	})
	// ... and trades a pairing code for its key here (an extension page only).
	root.HandleFunc(browser.PairPath, func(w http.ResponseWriter, r *http.Request) {
		if s.Browser == nil {
			http.NotFound(w, r)
			return
		}
		s.Browser.ServePair(w, r)
	})
	if s.O.Console != nil {
		root.Handle("/", s.O.Console)
	}
	return withCommonHeaders(s.logRequests(s.checkHost(root)))
}

// RequestIDHeader is the response header that returns the request ID; VersionHeader is the response header that returns
// the server version.
const (
	RequestIDHeader = "Loop-Now-Request-Id"
	VersionHeader   = "Loop-Now-Version"
)

// withCommonHeaders is the outermost middleware of every entry point: it generates a request ID (UUIDv7) for the
// request and puts it in the context, and writes the request ID and the server version into the response, on both
// successful and failed responses. Pages say no-transform (noTransformPages).
func withCommonHeaders(next http.Handler) http.Handler {
	version := buildinfo.Version()
	pages := noTransformPages(next)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id := uuid.Must(uuid.NewV7()).String()
		w.Header().Set(RequestIDHeader, id)
		w.Header().Set(VersionHeader, version)
		pages.ServeHTTP(w, r.WithContext(reqid.With(r.Context(), id)))
	})
}

// ---- Middleware ----

// checkHost rejects requests whose Host is not on the allowlist, to prevent DNS rebinding.
func (s *Server) checkHost(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		host := r.Host
		if h, _, err := net.SplitHostPort(host); err == nil {
			host = h
		}
		host = strings.ToLower(strings.TrimSuffix(strings.TrimPrefix(host, "["), "]"))
		if !slices.Contains(s.O.AllowedHosts, host) {
			writeError(w, &apperr.Error{Status: http.StatusForbidden, Code: apperr.CodeInvalidHost, Message: "The request's Host is not allowed. Add it to LOOP_NOW_ALLOWED_HOSTS on the server."})
			return
		}
		next.ServeHTTP(w, r)
	})
}

// cors sends CORS headers only for allowlisted origins; a request with an Origin not on the allowlist is always
// rejected, and no write is performed. This holds for reads too: a page from an Agent folder (the raw file endpoints) runs
// sandboxed as an opaque origin and its requests carry "Origin: null", which is never same-origin and can never be on the
// allowlist (the configuration accepts only http(s) origins), so it cannot act as the console. Same-origin requests (the console served by the server itself) need no
// allowlist: browsers also send Origin on same-origin write requests, and it equals this request's scheme://Host, while
// Host has already passed the checkHost allowlist.
func (s *Server) cors(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if origin != "" && !sameOrigin(r, origin) {
			if !slices.Contains(s.O.ConsoleOrigins, origin) {
				writeError(w, &apperr.Error{Status: http.StatusForbidden, Code: apperr.CodeForbiddenOrigin, Message: "The request's Origin is not an allowed console origin. Add it to LOOP_NOW_CONSOLE_ORIGINS on the server."})
				return
			}
			h := w.Header()
			h.Set("Access-Control-Allow-Origin", origin)
			h.Add("Vary", "Origin")
			h.Set("Access-Control-Expose-Headers", "ETag, "+RequestIDHeader+", "+VersionHeader+", Content-Disposition, Content-Length")
			if r.Method == http.MethodOptions && r.Header.Get("Access-Control-Request-Method") != "" {
				h.Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE")
				h.Set("Access-Control-Allow-Headers", "Content-Type, If-Match, Last-Event-ID")
				h.Set("Access-Control-Max-Age", "600")
				w.WriteHeader(http.StatusNoContent)
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

// sameOrigin reports whether origin is the origin of this request itself.
func sameOrigin(r *http.Request, origin string) bool {
	scheme := "http"
	if r.TLS != nil {
		scheme = "https"
	}
	return strings.EqualFold(origin, scheme+"://"+r.Host)
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (r *statusRecorder) WriteHeader(code int) {
	r.status = code
	r.ResponseWriter.WriteHeader(code)
}

func (r *statusRecorder) Flush() {
	if f, ok := r.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func (r *statusRecorder) Unwrap() http.ResponseWriter { return r.ResponseWriter }

// logRequests logs the method, path, status and duration; it never logs the request body, nor headers such as
// Authorization.
func (s *Server) logRequests(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(rec, r)
		s.Log.Debug("HTTP request", "requestId", reqid.From(r.Context()), "method", r.Method, "path", r.URL.Path, "status", rec.status, "duration", time.Since(start))
	})
}

// ---- Common handling ----

func writeJSON(w http.ResponseWriter, status int, v any) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		http.Error(w, "internal error", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_, _ = w.Write(buf.Bytes())
}

func writeError(w http.ResponseWriter, err error) {
	e, ok := apperr.As(err)
	if !ok {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			e = apperr.TooLarge("The request body exceeds the size limit.")
		} else {
			e = &apperr.Error{Status: http.StatusInternalServerError, Code: apperr.CodeInternal, Message: "Internal server error."}
		}
	}
	body := apitypes.ErrorBody{Error: apitypes.ErrorDetail{Code: e.Code, Message: e.Message, Details: e.Details}}
	for _, f := range e.Fields {
		body.Error.Fields = append(body.Error.Fields, apitypes.FieldError{Field: f.Field, Message: f.Message})
	}
	writeJSON(w, e.Status, body)
}

// fail writes the error response and logs internal errors in one place.
func (s *Server) fail(w http.ResponseWriter, r *http.Request, err error) {
	if _, ok := apperr.As(err); !ok {
		var tooLarge *http.MaxBytesError
		if !errors.As(err, &tooLarge) && !errors.Is(err, context.Canceled) {
			s.Log.Error("request failed", "requestId", reqid.From(r.Context()), "method", r.Method, "path", r.URL.Path, "err", err)
		}
	}
	writeError(w, err)
}

// readJSON parses a JSON request body, rejecting unknown fields and oversized bodies.
func readJSON(w http.ResponseWriter, r *http.Request, limit int64, v any) error {
	body := http.MaxBytesReader(w, r.Body, limit)
	dec := json.NewDecoder(body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			return apperr.TooLarge("The request body exceeds the size limit.")
		}
		return apperr.Invalid("body", "The request body is not valid JSON or contains unknown fields: "+err.Error())
	}
	if dec.More() {
		return apperr.Invalid("body", "The request body must contain a single JSON object.")
	}
	return nil
}

func readBody(w http.ResponseWriter, r *http.Request, limit int64) ([]byte, error) {
	b, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			return nil, apperr.TooLarge("The request body exceeds the size limit.")
		}
		return nil, err
	}
	return b, nil
}

func pathUUID(r *http.Request, name string) (uuid.UUID, error) {
	id, err := uuid.Parse(r.PathValue(name))
	if err != nil {
		return uuid.Nil, apperr.NotFound("Resource") // a malformed ID cannot match any resource
	}
	return id, nil
}

// jsonLimit is the general limit for JSON request bodies.
const jsonLimit = 1 << 20
