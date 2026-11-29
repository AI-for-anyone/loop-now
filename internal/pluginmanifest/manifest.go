// Package pluginmanifest reads and validates plugin manifests (plugins/SPEC.md §2). It is shared by the server and
// loopctl, and does not depend on any other server package.
package pluginmanifest

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// ManifestFile is the only manifest file in a plugin directory.
const ManifestFile = "package.json"

// Manifest is a validated manifest, stored as-is in plugins.manifest; event triggers use its events to find
// subscribers. The first part is the API's PluginManifest; Platform is the path of the platform side for the plugin
// host, relative to the install directory.
type Manifest struct {
	ID                 string        `json:"id"`
	Name               string        `json:"name"`
	Version            string        `json:"version"`
	DisplayName        Text          `json:"displayName"`
	Description        Text          `json:"description"`
	MinPlatformVersion *string       `json:"minPlatformVersion"`
	Events             []string      `json:"events"`
	Permissions        []string      `json:"permissions"`
	FailClosed         bool          `json:"failClosed"`
	ConfigSchema       Schema        `json:"configSchema"`
	Accounts           []AccountKind `json:"accounts"`
	Components         Components    `json:"components"`
	// IgnoredAgentSide lists the fields of an Agent side the package declares, such as pi.extensions or
	// loopNow.mcpServers. Plugins have only a platform side since 2026-11-28 (plugins/SPEC.md §0): these fields are
	// read only to say that they are not used.
	IgnoredAgentSide []string `json:"ignoredAgentSide"`

	Platform string `json:"platform"`
	// OwnDisplayName reports that DisplayName is the package's own loopNow.displayName (not a fallback to the npm
	// name or the id). It is only set while reading the manifest and is not stored.
	OwnDisplayName bool `json:"-"`
}

// AccountKind is an account kind declared by the manifest.
type AccountKind struct {
	Kind     string `json:"kind"`
	Label    Text   `json:"label"`
	Fields   Schema `json:"fields"`
	Multiple bool   `json:"multiple"`
}

// Action is a console action button. Fields is the form's JSON Schema, an empty object when there is no input.
type Action struct {
	ID     string   `json:"id"`
	Label  Text     `json:"label"`
	Where  []string `json:"where"`
	Fields Schema   `json:"fields"`
}

// Channel is a channel.
type Channel struct {
	ID    string `json:"id"`
	Label Text   `json:"label"`
	// ManageIdentities reports that this channel can manage external identities on their behalf
	// (plugins/SPEC.md §12); it requires the identities.manage scope.
	ManageIdentities bool `json:"manageIdentities"`
}

// ManagingChannels returns the channels declared as able to manage external identities.
func (m Manifest) ManagingChannels() []string {
	out := []string{}
	for _, c := range m.Components.Channels {
		if c.ManageIdentities {
			out = append(out, c.ID)
		}
	}
	return out
}

// Schedule is a scheduled job.
type Schedule struct {
	ID   string `json:"id"`
	Cron string `json:"cron"`
}

// Components is the breakdown of parts shown before installing.
type Components struct {
	Platform  bool       `json:"platform"`
	Actions   []Action   `json:"actions"`
	Channels  []Channel  `json:"channels"`
	HTTP      bool       `json:"http"`
	Schedules []Schedule `json:"schedules"`
}

// legacyAgentSide holds the Agent side that manifests stored before 2026-11-28 carry; reading such a manifest turns
// it into IgnoredAgentSide.
type legacyAgentSide struct {
	Extensions    []string                   `json:"extensions"`
	Skills        []string                   `json:"skills"`
	Bin           []string                   `json:"bin"`
	MCPServers    map[string]json.RawMessage `json:"mcpServers"`
	ProviderState map[string]json.RawMessage `json:"providerState"`
}

// UnmarshalJSON reads a stored manifest; one stored before 2026-11-28 has no ignoredAgentSide, and its Agent side
// fields give it.
func (m *Manifest) UnmarshalJSON(b []byte) error {
	type plain Manifest
	var v struct {
		plain
		legacyAgentSide
	}
	if err := json.Unmarshal(b, &v); err != nil {
		return err
	}
	*m = Manifest(v.plain)
	if m.IgnoredAgentSide == nil {
		m.IgnoredAgentSide = []string{}
		l := v.legacyAgentSide
		for _, f := range []struct {
			name string
			set  bool
		}{
			{"pi.extensions", len(l.Extensions) > 0}, {"pi.skills", len(l.Skills) > 0}, {"loopNow.mcpServers", len(l.MCPServers) > 0},
			{"loopNow.bin", len(l.Bin) > 0}, {"loopNow.providerState", len(l.ProviderState) > 0},
		} {
			if f.set {
				m.IgnoredAgentSide = append(m.IgnoredAgentSide, f.name)
			}
		}
	}
	return nil
}

// PublicManifest is the API's PluginManifest (without paths).
type PublicManifest struct {
	ID                 string        `json:"id"`
	Name               string        `json:"name"`
	Version            string        `json:"version"`
	DisplayName        Text          `json:"displayName"`
	Description        Text          `json:"description"`
	MinPlatformVersion *string       `json:"minPlatformVersion"`
	Events             []string      `json:"events"`
	Permissions        []string      `json:"permissions"`
	FailClosed         bool          `json:"failClosed"`
	ConfigSchema       Schema        `json:"configSchema"`
	Accounts           []AccountKind `json:"accounts"`
	Components         Components    `json:"components"`
	IgnoredAgentSide   []string      `json:"ignoredAgentSide"`
}

// Public returns the manifest as exposed by the API.
func (m Manifest) Public() PublicManifest {
	return PublicManifest{ID: m.ID, Name: m.Name, Version: m.Version, DisplayName: m.DisplayName, Description: m.Description,
		MinPlatformVersion: m.MinPlatformVersion, Events: m.Events, Permissions: m.Permissions, FailClosed: m.FailClosed,
		ConfigSchema: m.ConfigSchema, Accounts: m.Accounts, Components: m.Components, IgnoredAgentSide: nonNil(m.IgnoredAgentSide)}
}

// HookKind is the kind of an event (plugins/SPEC.md §4).
type HookKind string

const (
	HookIntercept HookKind = "intercept"
	HookModify    HookKind = "modify"
	HookClaim     HookKind = "claim"
	HookObserve   HookKind = "observe"
)

// Events lists every event the platform produces, with its kind.
var Events = map[string]HookKind{
	"run.before_start": HookIntercept, "task.before_start": HookIntercept, "node.before_start": HookIntercept,
	"node.before_submit": HookIntercept, "inbox.before_send": HookIntercept,
	"message.before_enqueue": HookModify, "inbox.before_deliver": HookModify, "sleep.before_schedule": HookModify,
	"console.command": HookClaim,
	"run.queued":      HookObserve, "run.started": HookObserve, "run.ended": HookObserve,
	"task.started": HookObserve, "task.waiting": HookObserve, "task.blocked": HookObserve, "task.completed": HookObserve, "task.cancelled": HookObserve,
	"node.started": HookObserve, "node.submitted": HookObserve, "node.blocked": HookObserve,
	"inbox.received": HookObserve, "inbox.read": HookObserve, "inbox.cancelled": HookObserve,
	"question.asked": HookObserve, "question.answered": HookObserve, "sleep.requested": HookObserve, "sleep.woken": HookObserve,
	"agent.created": HookObserve, "agent.updated": HookObserve, "agent.deleted": HookObserve,
	"pi.started": HookObserve, "pi.exited": HookObserve, "model.retry": HookObserve, "context.compacted": HookObserve,
	"folder.changed": HookObserve, "plugin.enabled": HookObserve, "plugin.disabled": HookObserve, "plugin.config_changed": HookObserve,
	// channel.outbound goes only to the plugin that owns the message thread (plugins/SPEC.md §11); it is not
	// broadcast to subscribers.
	"channel.outbound": HookObserve, "identity.inbound": HookObserve,
}

// Permissions lists the allowed values of the manifest's permissions (plugins/SPEC.md §5).
var Permissions = []string{"agents.read", "agents.write", "tasks.read", "tasks.write", "runs.read", "inbox.read", "inbox.send",
	"folders.read", "folders.write", "identities.read", "identities.manage", "state", "accounts.read"}

var (
	idPattern      = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$`)
	versionPattern = regexp.MustCompile(`^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$`)
	kindPattern    = regexp.MustCompile(`^[a-z][a-z0-9_]{0,31}$`)
	slugPattern    = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,63}$`)
	idFromName     = regexp.MustCompile(`[^a-z0-9]+`)
)

// ValidID reports whether id is a valid plugin id.
func ValidID(id string) bool { return idPattern.MatchString(id) }

// packageJSON is the part of package.json that the platform reads. The pi section and loopNow's mcpServers, bin and
// providerState are an Agent side, which plugins no longer have: they are read only to name them in
// IgnoredAgentSide, and their content is not checked.
type packageJSON struct {
	Name        string          `json:"name"`
	Version     string          `json:"version"`
	Description Text            `json:"description"`
	Pi          json.RawMessage `json:"pi"`
	LoopNow     *struct {
		ID                 string          `json:"id"`
		DisplayName        Text            `json:"displayName"`
		MinPlatformVersion *string         `json:"minPlatformVersion"`
		Platform           string          `json:"platform"`
		Events             []string        `json:"events"`
		Permissions        []string        `json:"permissions"`
		FailClosed         bool            `json:"failClosed"`
		ConfigSchema       *Schema         `json:"configSchema"`
		Accounts           []AccountKind   `json:"accounts"`
		MCPServers         json.RawMessage `json:"mcpServers"`
		Bin                json.RawMessage `json:"bin"`
		Actions            []Action        `json:"actions"`
		HTTP               bool            `json:"http"`
		Schedule           []Schedule      `json:"schedule"`
		Channels           []Channel       `json:"channels"`
		ProviderState      json.RawMessage `json:"providerState"`
	} `json:"loopNow"`
}

// agentSide returns the Agent side fields the package declares with a value (an empty list or object counts as not
// declared): every key of the pi section, then loopNow's mcpServers, bin and providerState.
func (pkg packageJSON) agentSide() []string {
	out := []string{}
	var pi map[string]json.RawMessage
	if json.Unmarshal(pkg.Pi, &pi) == nil && pi != nil {
		for _, k := range slices.Sorted(maps.Keys(pi)) {
			if declared(pi[k]) {
				out = append(out, "pi."+k)
			}
		}
	} else if declared(pkg.Pi) {
		out = append(out, "pi")
	}
	if ln := pkg.LoopNow; ln != nil {
		for _, f := range []struct {
			name string
			raw  json.RawMessage
		}{{"loopNow.mcpServers", ln.MCPServers}, {"loopNow.bin", ln.Bin}, {"loopNow.providerState", ln.ProviderState}} {
			if declared(f.raw) {
				out = append(out, f.name)
			}
		}
	}
	return out
}

// declared reports whether a raw manifest value is set: not missing, null, false, an empty string, list or object
// (the SDK's validate uses the same rule).
func declared(raw json.RawMessage) bool {
	switch strings.TrimSpace(string(raw)) {
	case "", "null", "false", `""`, "[]", "{}":
		return false
	}
	var v any
	if json.Unmarshal(raw, &v) != nil {
		return true
	}
	switch t := v.(type) {
	case []any:
		return len(t) > 0
	case map[string]any:
		return len(t) > 0
	}
	return true
}

// ReadManifest reads and validates the manifest of a plugin directory: the loopNow section of package.json. A
// plugin is its platform side (loopNow.platform); a package with only an Agent side (a plain Pi package) is
// refused, and the Agent side of a package that has both is ignored and named in IgnoredAgentSide. Only this
// function decides where the manifest lives. platformVersion is the platform's release version; when it is not of
// the form YYYY.MM (a development build), minPlatformVersion is not checked.
func ReadManifest(dir, platformVersion string) (Manifest, error) {
	b, err := os.ReadFile(filepath.Join(dir, ManifestFile))
	if errors.Is(err, os.ErrNotExist) {
		return Manifest{}, invalid("The plugin folder has no " + ManifestFile)
	}
	if err != nil {
		return Manifest{}, err
	}
	var pkg packageJSON
	if err := json.Unmarshal(b, &pkg); err != nil {
		return Manifest{}, invalid(ManifestFile + " is not valid JSON: " + err.Error())
	}
	if pkg.Pi == nil && pkg.LoopNow == nil {
		return Manifest{}, invalid(ManifestFile + " has no loopNow section, so it is not a plugin.")
	}
	m := Manifest{Name: pkg.Name, Version: pkg.Version, Description: pkg.Description, Events: []string{}, Permissions: []string{},
		Accounts: []AccountKind{}, IgnoredAgentSide: pkg.agentSide()}
	if !versionPattern.MatchString(m.Version) {
		return Manifest{}, invalid("version must be 1 to 64 letters, digits, dots, plus signs or hyphens.")
	}
	ln := pkg.LoopNow
	if ln == nil || ln.Platform == "" {
		if len(m.IgnoredAgentSide) > 0 {
			return Manifest{}, invalid(AgentSideOnly(m.IgnoredAgentSide))
		}
		return Manifest{}, invalid("The plugin has no platform side: declare its entry file in loopNow.platform.")
	}
	m.ID, m.DisplayName, m.MinPlatformVersion, m.Platform, m.FailClosed = ln.ID, ln.DisplayName, ln.MinPlatformVersion, ln.Platform, ln.FailClosed
	m.Events, m.Permissions = nonNil(ln.Events), nonNil(ln.Permissions)
	if ln.ConfigSchema != nil {
		m.ConfigSchema = *ln.ConfigSchema
	}
	if ln.Accounts != nil {
		m.Accounts = ln.Accounts
	}
	m.Components.Actions, m.Components.Channels, m.Components.Schedules, m.Components.HTTP = ln.Actions, ln.Channels, ln.Schedule, ln.HTTP
	if m.ID == "" {
		// No loopNow.id: use the npm name without its scope as the id.
		name := m.Name
		if i := strings.LastIndex(name, "/"); i >= 0 {
			name = name[i+1:]
		}
		m.ID = strings.Trim(idFromName.ReplaceAllString(strings.ToLower(name), "-"), "-")
		if len(m.ID) > 64 {
			m.ID = strings.Trim(m.ID[:64], "-")
		}
	}
	if !idPattern.MatchString(m.ID) {
		return Manifest{}, invalid("loopNow.id must be 1 to 64 lowercase letters, digits or hyphens, and must not start or end with a hyphen.")
	}
	if err := m.Description.Check("description"); err != nil {
		return Manifest{}, err
	}
	if err := m.DisplayName.Check("loopNow.displayName"); err != nil {
		return Manifest{}, err
	}
	m.OwnDisplayName = m.DisplayName.String() != ""
	if !m.OwnDisplayName {
		m.DisplayName = PlainText(m.Name)
		if m.Name == "" {
			m.DisplayName = PlainText(m.ID)
		}
	}
	if err := m.validate(dir, platformVersion); err != nil {
		return Manifest{}, err
	}
	m.Components.Platform = true
	if m.Components.Actions == nil {
		m.Components.Actions = []Action{}
	}
	if m.Components.Channels == nil {
		m.Components.Channels = []Channel{}
	}
	if m.Components.Schedules == nil {
		m.Components.Schedules = []Schedule{}
	}
	return m, nil
}

func (m *Manifest) validate(dir, platformVersion string) error {
	if m.MinPlatformVersion != nil && !versionAtLeast(platformVersion, *m.MinPlatformVersion) {
		return invalid(fmt.Sprintf("The plugin requires platform version %s or later; the current version is %s.", *m.MinPlatformVersion, platformVersion))
	}
	seen := map[string]bool{}
	for _, e := range m.Events {
		if _, ok := Events[e]; !ok {
			return invalid("In loopNow.events, " + strconv.Quote(e) + " is not a platform event.")
		}
		if seen[e] {
			return invalid("In loopNow.events, " + strconv.Quote(e) + " appears more than once.")
		}
		seen[e] = true
	}
	for _, p := range m.Permissions {
		if !slices.Contains(Permissions, p) {
			return invalid("In loopNow.permissions, " + strconv.Quote(p) + " is not an available scope.")
		}
	}
	if err := checkPath(dir, m.Platform, "loopNow.platform", false); err != nil {
		return err
	}
	if t, ok := m.ConfigSchema.Map()["type"]; ok && t != "object" {
		return invalid("loopNow.configSchema must have type object.")
	}
	if err := CheckSchemaText("loopNow.configSchema", m.ConfigSchema.Map()); err != nil {
		return err
	}
	if _, err := CompileSchema(m.ConfigSchema.Map(), false); err != nil {
		return invalid("loopNow.configSchema is not a valid JSON Schema: " + err.Error())
	}
	kinds := map[string]bool{}
	for i, a := range m.Accounts {
		if !kindPattern.MatchString(a.Kind) || kinds[a.Kind] {
			return invalid("Each kind in loopNow.accounts must be unique, use only lowercase letters, digits or underscores, and start with a letter.")
		}
		kinds[a.Kind] = true
		if err := a.Label.Check(fmt.Sprintf("loopNow.accounts[%d].label", i)); err != nil {
			return err
		}
		if a.Fields.IsZero() {
			return invalid("loopNow.accounts entry " + a.Kind + " has no fields.")
		}
		if err := CheckSchemaText(fmt.Sprintf("loopNow.accounts[%d].fields", i), a.Fields.Map()); err != nil {
			return err
		}
		if _, err := CompileSchema(a.Fields.Map(), true); err != nil {
			return invalid("loopNow.accounts entry " + a.Kind + " has fields that are not a valid JSON Schema: " + err.Error())
		}
	}
	ids := map[string]bool{}
	for i, a := range m.Components.Actions {
		if err := a.Label.Check(fmt.Sprintf("loopNow.actions[%d].label", i)); err != nil {
			return err
		}
		if !slugPattern.MatchString(a.ID) || ids[a.ID] || a.Label.String() == "" || len(a.Where) == 0 {
			return invalid("Each entry in loopNow.actions must have a unique id, a label and where.")
		}
		if !a.Fields.IsZero() {
			if err := CheckSchemaText(fmt.Sprintf("loopNow.actions[%d].fields", i), a.Fields.Map()); err != nil {
				return err
			}
			if _, err := CompileSchema(a.Fields.Map(), true); err != nil {
				return invalid("loopNow.actions entry " + a.ID + " has fields that are not a valid JSON Schema: " + err.Error())
			}
		}
		ids[a.ID] = true
		for _, w := range a.Where {
			if !slices.Contains([]string{"agent", "task", "project", "identity", "global"}, w) {
				return invalid("In loopNow.actions, where can only contain agent, task, project, identity or global.")
			}
		}
	}
	channelIDs := map[string]bool{}
	for i, c := range m.Components.Channels {
		if err := c.Label.Check(fmt.Sprintf("loopNow.channels[%d].label", i)); err != nil {
			return err
		}
		if !slugPattern.MatchString(c.ID) || c.Label.String() == "" || channelIDs[c.ID] {
			return invalid("Each entry in loopNow.channels must have a unique id and a label.")
		}
		channelIDs[c.ID] = true
		if c.ManageIdentities && !slices.Contains(m.Permissions, "identities.manage") {
			return invalid("loopNow.channels entry " + c.ID + " can manage external identities, so identities.manage must be declared in permissions.")
		}
	}
	scheduleIDs := map[string]bool{}
	for _, sc := range m.Components.Schedules {
		if !slugPattern.MatchString(sc.ID) || scheduleIDs[sc.ID] {
			return invalid("Each entry in loopNow.schedule must have a unique id.")
		}
		scheduleIDs[sc.ID] = true
		if _, err := ParseCron(sc.Cron); err != nil {
			return invalid("loopNow.schedule entry " + sc.ID + ": " + err.Error())
		}
	}
	return nil
}

// AgentSideOnly is the message that refuses a package whose only side is an Agent side (fields lists its fields).
func AgentSideOnly(fields []string) string {
	return "This package only has an Agent side (" + strings.Join(fields, ", ") + "). Loop Now plugins no longer give " +
		"Agents Pi extensions, Skills, MCP servers or CLIs; a plugin needs a platform side (loopNow.platform)."
}

// checkPath requires a manifest path to be inside the plugin directory and to exist; when allowDir is false it
// must be a file.
func checkPath(dir, rel, field string, allowDir bool) error {
	clean := filepath.Clean(rel)
	if rel == "" || filepath.IsAbs(rel) || clean == ".." || strings.HasPrefix(clean, ".."+string(filepath.Separator)) {
		return invalid(field + ": " + strconv.Quote(rel) + " must be a relative path inside the plugin folder.")
	}
	info, err := os.Stat(filepath.Join(dir, clean))
	if err != nil {
		return invalid(field + ": " + strconv.Quote(rel) + " does not exist.")
	}
	if info.IsDir() && !allowDir {
		return invalid(field + ": " + strconv.Quote(rel) + " must be a file.")
	}
	return nil
}

// versionAtLeast compares release versions of the form YYYY.MM; when the platform version is not of that form (a
// development build) the requirement counts as met.
func versionAtLeast(platform, required string) bool {
	have, ok := releaseParts(platform)
	if !ok {
		return true
	}
	want, ok := releaseParts(required)
	if !ok {
		return false
	}
	for i := range max(len(have), len(want)) {
		var h, w int
		if i < len(have) {
			h = have[i]
		}
		if i < len(want) {
			w = want[i]
		}
		if h != w {
			return h > w
		}
	}
	return true
}

func releaseParts(v string) ([]int, bool) {
	fields := strings.FieldsFunc(v, func(r rune) bool { return r == '.' || r == '-' || r == '+' })
	var out []int
	for _, f := range fields {
		n, err := strconv.Atoi(f)
		if err != nil {
			break
		}
		out = append(out, n)
	}
	return out, len(out) >= 2
}

func nonNil(v []string) []string {
	if v == nil {
		return []string{}
	}
	return v
}

// Error describes how a manifest or a config breaks the rules.
type Error struct{ Message string }

func (e *Error) Error() string { return e.Message }

func invalid(message string) error {
	return &Error{Message: message}
}
