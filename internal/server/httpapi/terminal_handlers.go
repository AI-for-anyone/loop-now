package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"

	"loop-now/internal/server/agentruntime"
	"loop-now/internal/server/apperr"
	"loop-now/internal/server/auth"
	"loop-now/internal/server/browser/ws"
	"loop-now/internal/server/confirmation"
	"loop-now/internal/server/store"
	"loop-now/internal/server/terminal"
)

// The reasons the terminal cannot be used (the TerminalRefusal schema).
const (
	TerminalOff               = "off"
	TerminalRoot              = "root"
	TerminalNotLoopback       = "not_loopback"
	TerminalUnsupportedSystem = "unsupported_system"
	terminalDeviceNotAllowed  = "device_not_allowed"
	terminalAccountChanged    = "account_changed"
)

// How a device may use the terminal (Device.terminalAccess).
const (
	deviceTerminalAccount = "account"
	deviceTerminalAllowed = "allowed"
	deviceTerminalNone    = "none"
)

// The terminal usage record keeps store.TerminalUsageKeep (30 days) and shows at most 500 entries.
const (
	terminalUsageKeep  = store.TerminalUsageKeep
	terminalUsageLimit = 500
)

// TerminalSetup is how the server runs terminals, from the app.
type TerminalSetup struct {
	// Service runs the terminals.
	Service *terminal.Service
	// Confirmations takes the person's confirmations from the desktop app; it may have no channel.
	Confirmations *confirmation.Service
	// Unavailable is why this server cannot run terminals at all (TerminalRoot, TerminalNotLoopback,
	// TerminalUnsupportedSystem); empty when it can.
	Unavailable string
	// ConfigOn is LOOP_NOW_TERMINAL=on on a server the desktop app does not run: on at start, until turned off.
	ConfigOn bool
}

// terminalState is the switch as the server holds it: the saved one, or the configuration's for this run.
type terminalState struct {
	setup TerminalSetup

	mu      sync.Mutex
	enabled bool
	source  string // "confirmation" or "configuration" while enabled
}

// SetupTerminal reads the saved switch and makes the terminal operations work; without it they say the terminal is
// unavailable.
func (s *Server) SetupTerminal(ctx context.Context, setup TerminalSetup) error {
	on, err := s.Store.GetTerminalEnabled(ctx)
	if err != nil {
		return err
	}
	// Entries past 30 days go at every start too (and in the daily maintenance), even when nothing new is recorded.
	if n, err := s.Store.PruneTerminalUsage(ctx, time.Now().Add(-terminalUsageKeep)); err != nil {
		s.Log.Warn("could not prune the terminal usage record", "err", err)
	} else if n > 0 {
		s.Log.Info("pruned old terminal usage", "rows", n)
	}
	st := &terminalState{setup: setup}
	switch {
	case on:
		st.enabled, st.source = true, "confirmation"
	case setup.ConfigOn:
		st.enabled, st.source = true, "configuration"
		s.recordTerminalUsage(ctx, store.TerminalUsage{Kind: "enabled", ByKind: strPtr(terminal.ActorConfiguration)})
	}
	s.terminal = st
	return nil
}

func strPtr(s string) *string { return &s }

// TerminalSettings mirrors the TerminalSettings schema.
type TerminalSettings struct {
	Enabled      bool    `json:"enabled"`
	Source       *string `json:"source"`
	Unavailable  *string `json:"unavailable"`
	Confirmation string  `json:"confirmation"`
}

func (s *Server) terminalSettings() TerminalSettings {
	out := TerminalSettings{Confirmation: "none"}
	st := s.terminal
	if st == nil {
		out.Unavailable = strPtr(TerminalUnsupportedSystem)
		return out
	}
	st.mu.Lock()
	out.Enabled = st.enabled
	if st.enabled {
		out.Source = strPtr(st.source)
	}
	st.mu.Unlock()
	if st.setup.Unavailable != "" {
		out.Unavailable = strPtr(st.setup.Unavailable)
	}
	if st.setup.Confirmations.Available() {
		out.Confirmation = "desktop"
	}
	return out
}

func (s *Server) terminalEnabled() bool {
	st := s.terminal
	if st == nil {
		return false
	}
	st.mu.Lock()
	defer st.mu.Unlock()
	return st.enabled
}

func terminalUnavailable(reason, message string) error {
	return &apperr.Error{Status: http.StatusForbidden, Code: apperr.CodeTerminalUnavailable, Message: message, Details: map[string]string{"reason": reason}}
}

func confirmationRequired(message string) error {
	return &apperr.Error{Status: http.StatusForbidden, Code: apperr.CodeConfirmationRequired, Message: message}
}

// currentAccount is the Loop Now account this computer is signed in to now; empty when signed out.
func (s *Server) currentAccount() string {
	if s.Relay == nil {
		return ""
	}
	st := s.Relay.AccountStatus()
	if !st.SignedIn || st.AccountID == nil {
		return ""
	}
	return *st.AccountID
}

// deviceTerminalAccess is how a device may use the terminal while the switch is on.
func deviceTerminalAccess(d store.DeviceSession, account string) string {
	if d.PairedVia == store.PairedViaAccount && d.PairedAccountID != nil && account != "" && *d.PairedAccountID == account {
		return deviceTerminalAccount
	}
	if d.TerminalAllowed {
		return deviceTerminalAllowed
	}
	return deviceTerminalNone
}

// terminalCaller is who asks for a terminal operation, once allowed.
type terminalCaller struct {
	actor terminal.Actor
}

// terminalAccess is the check every terminal operation and every attach makes: a console (never a token, a plugin or
// an Agent), the switch on, a server that can run terminals, and at the remote door a device that may use them. It
// returns who is asking, the refusal reason (with a nil error) or another error.
func (s *Server) terminalAccess(r *http.Request) (terminalCaller, string, error) {
	p := principal(r)
	if p.Kind != auth.KindConsole {
		return terminalCaller{}, "", apperr.Forbidden("Only the console can use the terminal.")
	}
	st := s.terminal
	if st == nil {
		return terminalCaller{}, TerminalUnsupportedSystem, nil
	}
	if st.setup.Unavailable != "" {
		return terminalCaller{}, st.setup.Unavailable, nil
	}
	if !s.terminalEnabled() {
		return terminalCaller{}, TerminalOff, nil
	}
	switch doorOf(r) {
	case DoorLocal:
		return terminalCaller{actor: terminal.Computer()}, "", nil
	case DoorRemote:
		if p.Device == uuid.Nil {
			return terminalCaller{}, "", deviceRequired()
		}
		d, _, err := s.Store.LookupDeviceSession(r.Context(), p.Device)
		if err != nil {
			if store.IsNotFound(err) {
				return terminalCaller{}, "", deviceRequired()
			}
			return terminalCaller{}, "", err
		}
		switch deviceTerminalAccess(d, s.currentAccount()) {
		case deviceTerminalNone:
			if d.PairedVia == store.PairedViaAccount {
				return terminalCaller{}, terminalAccountChanged, nil
			}
			return terminalCaller{}, terminalDeviceNotAllowed, nil
		}
		return terminalCaller{actor: terminal.Device(d.ID, d.Name)}, "", nil
	}
	return terminalCaller{}, "", apperr.Forbidden("Only the console can use the terminal.")
}

// terminalRefusalMessages say why, for the 403.
var terminalRefusalMessages = map[string]string{
	TerminalOff:               "The terminal is off. Turn it on in Settings › Terminal on the computer.",
	TerminalRoot:              "The terminal is not available: the server runs as root.",
	TerminalNotLoopback:       "The terminal is not available: the server's console listens on an address other than this computer's own (LOOP_NOW_LISTEN_ADDR).",
	TerminalUnsupportedSystem: "The terminal is not available on this system.",
	terminalDeviceNotAllowed:  "This device may not use the terminal. Allow it in Settings › Phones and other devices on the computer.",
	terminalAccountChanged:    "This device was paired through a Loop Now account this computer is no longer signed in to, so it may not use the terminal.",
}

// requireTerminal runs the check and writes the refusal; ok is false when it did.
func (s *Server) requireTerminal(w http.ResponseWriter, r *http.Request) (terminalCaller, bool) {
	c, reason, err := s.terminalAccess(r)
	if err == nil && reason != "" {
		err = terminalUnavailable(reason, terminalRefusalMessages[reason])
	}
	if err != nil {
		s.fail(w, r, err)
		return terminalCaller{}, false
	}
	return c, true
}

// recordTerminalUsage adds an entry to the usage record; a failure is only logged.
func (s *Server) recordTerminalUsage(ctx context.Context, u store.TerminalUsage) {
	if u.At.IsZero() {
		u.At = time.Now().UTC()
	}
	if err := s.Store.AddTerminalUsage(context.WithoutCancel(ctx), u, u.At.Add(-terminalUsageKeep)); err != nil {
		s.Log.Warn("could not record terminal usage", "kind", u.Kind, "err", err)
	}
}

// RecordTerminalEvent writes a terminal's event (opened, attached, closed, ended) to the usage record.
func (s *Server) RecordTerminalEvent(e terminal.Event) {
	u := store.TerminalUsage{At: e.At, Kind: e.Kind, TerminalID: &e.Terminal, TerminalNumber: &e.Number}
	if e.By != nil {
		u.ByKind, u.ByDeviceID, u.ByDeviceName = strPtr(e.By.Kind), e.By.DeviceID, e.By.DeviceName
	}
	if e.EndReason != nil {
		u.EndReason = strPtr(string(*e.EndReason))
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	s.recordTerminalUsage(ctx, u)
}

// TerminalAccessChanged closes the terminal connections of devices that may no longer use the terminal: call it when
// this computer's Loop Now account changed (signed out, or another account).
func (s *Server) TerminalAccessChanged() {
	if s.terminal == nil || s.terminal.setup.Service == nil {
		return
	}
	account := s.currentAccount()
	s.terminal.setup.Service.DropViewers(func(id uuid.UUID) bool {
		if id == uuid.Nil {
			return false
		}
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		d, _, err := s.Store.LookupDeviceSession(ctx, id)
		return err != nil || deviceTerminalAccess(d, account) == deviceTerminalNone
	})
}

// dropRemoteTerminalViewers closes every device's terminal connections (the remote door closed: its listener does not
// close the connections it handed over).
func (s *Server) dropRemoteTerminalViewers() {
	if s.terminal == nil || s.terminal.setup.Service == nil {
		return
	}
	s.terminal.setup.Service.DropViewers(func(id uuid.UUID) bool { return id != uuid.Nil })
}

func (s *Server) getTerminalAccess(w http.ResponseWriter, r *http.Request) {
	_, reason, err := s.terminalAccess(r)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	out := map[string]any{"allowed": reason == "", "reason": nil}
	if reason != "" {
		out["reason"] = reason
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) getTerminalSettings(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.terminalSettings())
}

func (s *Server) putTerminalSettings(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Enabled      *bool   `json:"enabled"`
		Confirmation *string `json:"confirmation"`
	}
	if err := readJSON(w, r, jsonLimit, &in); err != nil {
		s.fail(w, r, err)
		return
	}
	if in.Enabled == nil {
		s.fail(w, r, apperr.Invalid("enabled", "Required: true or false."))
		return
	}
	if in.Confirmation != nil && (*in.Confirmation == "" || len(*in.Confirmation) > 256) {
		s.fail(w, r, apperr.Invalid("confirmation", "From 1 to 256 characters."))
		return
	}
	st := s.terminal
	if st == nil {
		s.fail(w, r, terminalUnavailable(TerminalUnsupportedSystem, terminalRefusalMessages[TerminalUnsupportedSystem]))
		return
	}
	if *in.Enabled {
		if st.setup.Unavailable != "" {
			s.fail(w, r, terminalUnavailable(st.setup.Unavailable, terminalRefusalMessages[st.setup.Unavailable]))
			return
		}
		if s.terminalEnabled() {
			writeJSON(w, http.StatusOK, s.terminalSettings())
			return
		}
		if !st.setup.Confirmations.Available() {
			s.fail(w, r, confirmationRequired("This server takes no confirmation: the Loop Now app does not run it. Turn the terminal on in the server's configuration (LOOP_NOW_TERMINAL=on) at start."))
			return
		}
		token := ""
		if in.Confirmation != nil {
			token = *in.Confirmation
		}
		if !st.setup.Confirmations.Take(token, confirmation.EnableTerminal, uuid.Nil) {
			s.fail(w, r, confirmationRequired("Turning the terminal on needs your confirmation on this computer: turn it on in Settings › Terminal in the Loop Now app, and confirm with Touch ID or your login password."))
			return
		}
		if err := s.Store.PutTerminalEnabled(r.Context(), true); err != nil {
			s.fail(w, r, err)
			return
		}
		st.mu.Lock()
		st.enabled, st.source = true, "confirmation"
		st.mu.Unlock()
		s.Log.Info("the terminal was turned on with the person's confirmation")
		s.recordTerminalUsage(r.Context(), store.TerminalUsage{Kind: "enabled", ByKind: strPtr(terminal.ActorComputer)})
		writeJSON(w, http.StatusOK, s.terminalSettings())
		return
	}
	if err := s.Store.PutTerminalEnabled(r.Context(), false); err != nil {
		s.fail(w, r, err)
		return
	}
	st.mu.Lock()
	was := st.enabled
	st.enabled, st.source = false, ""
	st.mu.Unlock()
	if was {
		s.Log.Info("the terminal was turned off")
		if st.setup.Service != nil {
			ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
			st.setup.Service.EndAll(ctx, terminal.EndSwitchedOff)
			cancel()
		}
		s.recordTerminalUsage(r.Context(), store.TerminalUsage{Kind: "disabled", ByKind: strPtr(terminal.ActorComputer)})
	}
	writeJSON(w, http.StatusOK, s.terminalSettings())
}

// terminalUsageEvent mirrors the TerminalUsageEvent schema.
type terminalUsageEvent struct {
	ID             uuid.UUID          `json:"id"`
	At             time.Time          `json:"at"`
	Kind           string             `json:"kind"`
	By             *terminal.Actor    `json:"by"`
	TerminalID     *uuid.UUID         `json:"terminalId"`
	TerminalNumber *int               `json:"terminalNumber"`
	Device         *terminalDeviceRef `json:"device"`
	EndReason      *string            `json:"endReason"`
}

type terminalDeviceRef struct {
	ID   uuid.UUID `json:"id"`
	Name string    `json:"name"`
}

func (s *Server) listTerminalUsage(w http.ResponseWriter, r *http.Request) {
	list, err := s.Store.ListTerminalUsage(r.Context(), time.Now().Add(-terminalUsageKeep), terminalUsageLimit)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	out := make([]terminalUsageEvent, 0, len(list))
	for _, u := range list {
		e := terminalUsageEvent{ID: u.ID, At: u.At.UTC(), Kind: u.Kind, TerminalID: u.TerminalID, TerminalNumber: u.TerminalNumber, EndReason: u.EndReason}
		if u.ByKind != nil {
			e.By = &terminal.Actor{Kind: *u.ByKind, DeviceID: u.ByDeviceID, DeviceName: u.ByDeviceName}
		}
		if u.DeviceID != nil {
			name := ""
			if u.DeviceName != nil {
				name = *u.DeviceName
			}
			e.Device = &terminalDeviceRef{ID: *u.DeviceID, Name: name}
		}
		out = append(out, e)
	}
	writeJSON(w, http.StatusOK, map[string]any{"events": out})
}

func (s *Server) putDeviceTerminalPermission(w http.ResponseWriter, r *http.Request) {
	id, err := pathUUID(r, "deviceId")
	if err != nil {
		s.fail(w, r, err)
		return
	}
	var in struct {
		Allowed      *bool   `json:"allowed"`
		Confirmation *string `json:"confirmation"`
	}
	if err := readJSON(w, r, jsonLimit, &in); err != nil {
		s.fail(w, r, err)
		return
	}
	if in.Allowed == nil {
		s.fail(w, r, apperr.Invalid("allowed", "Required: true or false."))
		return
	}
	if in.Confirmation != nil && (*in.Confirmation == "" || len(*in.Confirmation) > 256) {
		s.fail(w, r, apperr.Invalid("confirmation", "From 1 to 256 characters."))
		return
	}
	if s.Devices == nil {
		s.fail(w, r, apperr.NotFound("Device"))
		return
	}
	d, _, err := s.Store.LookupDeviceSession(r.Context(), id)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if *in.Allowed == d.TerminalAllowed {
		writeJSON(w, http.StatusOK, s.deviceJSON(d))
		return
	}
	if *in.Allowed {
		var confirmations *confirmation.Service
		if s.terminal != nil {
			confirmations = s.terminal.setup.Confirmations
		}
		token := ""
		if in.Confirmation != nil {
			token = *in.Confirmation
		}
		if !confirmations.Available() {
			s.fail(w, r, confirmationRequired("This server takes no confirmation: the Loop Now app does not run it, so devices paired with a code cannot be allowed to use the terminal."))
			return
		}
		if !confirmations.Take(token, confirmation.AllowDeviceTerminal, id) {
			s.fail(w, r, confirmationRequired("Allowing a device to use the terminal needs your confirmation on this computer: allow it in the Loop Now app, and confirm with Touch ID or your login password."))
			return
		}
	}
	d, err = s.Devices.SetTerminalAllowed(r.Context(), id, *in.Allowed)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	kind := "device_allowed"
	if !*in.Allowed {
		kind = "device_disallowed"
		s.TerminalAccessChanged()
	}
	name := d.Name
	s.recordTerminalUsage(r.Context(), store.TerminalUsage{Kind: kind, ByKind: strPtr(terminal.ActorComputer), DeviceID: &d.ID, DeviceName: &name})
	writeJSON(w, http.StatusOK, s.deviceJSON(d))
}

func (s *Server) terminalService(w http.ResponseWriter, r *http.Request) (*terminal.Service, terminalCaller, bool) {
	c, ok := s.requireTerminal(w, r)
	if !ok {
		return nil, c, false
	}
	if s.terminal.setup.Service == nil {
		s.fail(w, r, terminalUnavailable(TerminalUnsupportedSystem, terminalRefusalMessages[TerminalUnsupportedSystem]))
		return nil, c, false
	}
	return s.terminal.setup.Service, c, true
}

func (s *Server) listTerminals(w http.ResponseWriter, r *http.Request) {
	svc, _, ok := s.terminalService(w, r)
	if !ok {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"terminals": svc.List(), "max": terminal.DefaultMaxRunning})
}

func (s *Server) createTerminal(w http.ResponseWriter, r *http.Request) {
	svc, c, ok := s.terminalService(w, r)
	if !ok {
		return
	}
	var in struct {
		Cols    *int       `json:"cols"`
		Rows    *int       `json:"rows"`
		AgentID *uuid.UUID `json:"agentId"`
	}
	if r.ContentLength != 0 {
		if err := readJSON(w, r, jsonLimit, &in); err != nil {
			s.fail(w, r, err)
			return
		}
	}
	size := func(field string, v *int) (int, bool) {
		if v == nil {
			return 0, true
		}
		if *v < 1 || *v > terminal.MaxSize {
			s.fail(w, r, apperr.Invalid(field, "From 1 to 1000."))
			return 0, false
		}
		return *v, true
	}
	cols, ok := size("cols", in.Cols)
	if !ok {
		return
	}
	rows, ok := size("rows", in.Rows)
	if !ok {
		return
	}
	start := terminal.Start{Cols: cols, Rows: rows, AgentID: in.AgentID}
	if in.AgentID != nil {
		dir, err := s.agentTerminalDir(r.Context(), *in.AgentID)
		if err != nil {
			s.fail(w, r, err)
			return
		}
		start.Dir = dir
	}
	info, err := svc.Create(c.actor, start)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, info)
}

// agentTerminalDir is the folder a terminal opened for an Agent starts in: where the Agent's CLI works in its regular
// conversation, that is the folder the person picked, else the Agent's own. A picked folder that is gone is an error:
// the shell never starts somewhere else instead.
func (s *Server) agentTerminalDir(ctx context.Context, id uuid.UUID) (string, error) {
	a, err := s.Store.GetAgent(ctx, id)
	if err != nil {
		return "", err
	}
	if a.WorkingDirectory != nil && *a.WorkingDirectory != "" && agentruntime.ForProvider(a.ModelProvider).Capabilities.WorkingDirectory {
		dir := *a.WorkingDirectory
		if info, err := os.Stat(dir); err != nil || !info.IsDir() {
			return "", apperr.Conflict(apperr.CodeWorkingFolderMissing, "The Agent's working folder "+dir+" is not a folder on this computer any more. Pick another one on the Agent's settings page.")
		}
		return dir, nil
	}
	f, err := s.Folders.AgentFolder(ctx, id)
	if err != nil {
		return "", err
	}
	return f.Dir, f.Ensure()
}

// cleanTerminalName trims a terminal's name and checks it: 1 to 64 characters, no control characters.
func cleanTerminalName(name string) (string, error) {
	name = strings.TrimSpace(name)
	switch {
	case name == "":
		return "", apperr.Invalid("name", "A name, or null for none.")
	case utf8.RuneCountInString(name) > terminal.MaxNameLength:
		return "", apperr.Invalid("name", "At most 64 characters.")
	case !utf8.ValidString(name) || strings.IndexFunc(name, unicode.IsControl) >= 0:
		return "", apperr.Invalid("name", "Must not contain control characters.")
	}
	return name, nil
}

func (s *Server) updateTerminal(w http.ResponseWriter, r *http.Request) {
	svc, _, ok := s.terminalService(w, r)
	if !ok {
		return
	}
	id, err := pathUUID(r, "terminalId")
	if err != nil {
		s.fail(w, r, err)
		return
	}
	var in map[string]json.RawMessage
	if err := readJSON(w, r, jsonLimit, &in); err != nil {
		s.fail(w, r, err)
		return
	}
	raw, present := in["name"]
	if !present {
		s.fail(w, r, apperr.Invalid("name", "Required: the new name, or null for none."))
		return
	}
	for field := range in {
		if field != "name" {
			s.fail(w, r, apperr.Invalid(field, "Unknown field."))
			return
		}
	}
	var name *string
	if err := json.Unmarshal(raw, &name); err != nil {
		s.fail(w, r, apperr.Invalid("name", "Must be a string or null."))
		return
	}
	if name != nil {
		clean, err := cleanTerminalName(*name)
		if err != nil {
			s.fail(w, r, err)
			return
		}
		name = &clean
	}
	info, err := svc.Rename(id, name)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, info)
}

func (s *Server) closeTerminal(w http.ResponseWriter, r *http.Request) {
	svc, c, ok := s.terminalService(w, r)
	if !ok {
		return
	}
	id, err := pathUUID(r, "terminalId")
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if err := svc.Close(r.Context(), id, c.actor); err != nil {
		s.fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) attachTerminal(w http.ResponseWriter, r *http.Request) {
	svc, c, ok := s.terminalService(w, r)
	if !ok {
		return
	}
	id, err := pathUUID(r, "terminalId")
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if _, err := svc.Get(id); err != nil {
		s.fail(w, r, err)
		return
	}
	conn, err := ws.Upgrade(w, r, terminal.MaxInput)
	if err != nil {
		return
	}
	// The request's context ends when the device is removed (see deviceAuth), which closes the connection.
	_ = svc.Serve(r.Context(), id, conn, c.actor)
}
