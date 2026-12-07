package httpapi

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"

	"loop-now/internal/server/apperr"
	"loop-now/internal/server/devices"
	"loop-now/internal/server/relay"
	"loop-now/internal/server/tunnel"
)

// relayBodyLimit is the largest body of the relay's signed call (the relay's own limit).
const relayBodyLimit = 16 << 10

func (s *Server) getComputer(w http.ResponseWriter, r *http.Request) {
	if s.Relay == nil {
		name := relay.ComputerName()
		writeJSON(w, http.StatusOK, relay.Computer{Name: name, DefaultName: name})
		return
	}
	writeJSON(w, http.StatusOK, s.Relay.Computer())
}

func (s *Server) updateComputer(w http.ResponseWriter, r *http.Request) {
	// A map, so a name that is null (back to the default) is told apart from one that is missing.
	var in map[string]json.RawMessage
	if err := readJSON(w, r, jsonLimit, &in); err != nil {
		s.fail(w, r, err)
		return
	}
	raw, ok := in["name"]
	if !ok {
		s.fail(w, r, apperr.Invalid("name", "Required: the new name, or null for the computer's own name."))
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
	if s.Relay == nil {
		s.fail(w, r, apperr.Conflict(apperr.CodeRelaySignedOut, "This server cannot keep a name for the computer: its relay file could not be read."))
		return
	}
	value := ""
	if name != nil {
		value = *name
	}
	c, err := s.Relay.SetComputerName(r.Context(), value)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, c)
}

func (s *Server) listRelayHosts(w http.ResponseWriter, r *http.Request) {
	hosts := []tunnel.ListedHost{}
	if s.Relay != nil {
		var err error
		if hosts, err = s.Relay.Hosts(r.Context()); err != nil {
			s.fail(w, r, err)
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"hosts": hosts})
}

func (s *Server) getRelayOpenLink(w http.ResponseWriter, r *http.Request) {
	var link *string
	if s.Relay != nil {
		if u := s.Relay.OpenLink(); u != "" {
			link = &u
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"url": link})
}

// createRelayPairingCode answers the relay's signed call (the relay contract's "The signed call (relay → host)"):
// every refusal is the same 401, and only this computer's log says why.
func (s *Server) createRelayPairingCode(w http.ResponseWriter, r *http.Request) {
	if doorOf(r) != DoorRemote {
		s.fail(w, r, apperr.Forbidden("Only the Loop Now relay calls this, through this computer's tunnel."))
		return
	}
	refuse := func(reason string) {
		address := ""
		if a := clientAddress(r); a != nil {
			address = *a
		}
		s.Log.Warn("refused a call that claims to come from the Loop Now relay", "reason", reason, "address", address)
		writeError(w, apperr.Unauthenticated("The call is not a valid signed call from the Loop Now relay."))
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, relayBodyLimit))
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			refuse("the body is over 16 KiB")
			return
		}
		s.fail(w, r, err)
		return
	}
	switch {
	case s.Relay == nil || s.Devices == nil:
		refuse("this server has no relay account")
		return
	case !s.Relay.State().Enabled:
		refuse("access from phones is off")
		return
	}
	if err := s.relayCalls.Verify(s.Relay.RelaySecret(), r.Method, relay.PairingCodesPath, r.Header, body); err != nil {
		var se *relay.SignatureError
		if errors.As(err, &se) {
			refuse(se.Reason)
			return
		}
		s.fail(w, r, err)
		return
	}
	var in struct {
		DeviceName *string `json:"deviceName"`
	}
	if len(bytes.TrimSpace(body)) > 0 {
		if err := json.Unmarshal(body, &in); err != nil {
			s.fail(w, r, apperr.Invalid("body", "Must be a JSON object."))
			return
		}
	}
	name := ""
	if in.DeviceName != nil {
		name = strings.TrimSpace(*in.DeviceName)
	}
	// The relay signs this call only for a browser signed in to the account this computer is signed in to, so the
	// device pairs through that account (Device.pairedVia).
	account := ""
	if id := s.Relay.AccountStatus().AccountID; id != nil {
		account = *id
	}
	p, err := s.Devices.NewRelayPairing(name, account)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	s.Log.Info("made a pairing code for a browser the Loop Now relay signed in", "pairingId", p.ID)
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{"code": p.Code, "expiresIn": int(devices.RelayPairingTTL.Seconds())})
}
