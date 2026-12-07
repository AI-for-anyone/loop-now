// Package confirmation keeps the person's confirmations for the changes only the person at this computer may make:
// turning the terminal on, and allowing a device paired with a code to use it.
//
// A request to the local API proves nothing about who sent it: an Agent's shell on this computer can send the same
// request as the console. So these changes need a confirmation, and only the Loop Now desktop app can ask for one. The
// app shows the system's own prompt (Touch ID, or the login password) when the person makes the change in its window;
// once it passes, the app asks the server for a confirmation of that one change through its channel, hands it to the
// page, and the page sends it with the change (TTL, used once, bound to the change and the device).
//
// The channel is a socket the app creates when it starts the server and gives it as an inherited file descriptor
// (LOOP_NOW_DESKTOP_CHANNEL names its number). It has no path, port or name another process could open, it is closed
// on exec so the server's children (Agents, terminals) do not get it, and nothing about it is in a file or an
// environment value another process could use. Another process of the same user could reach it only by taking over the
// app or the server process itself, which macOS's hardened runtime refuses for the signed app (and the app's fuses
// turn off its Node inspector and Node mode).
package confirmation

import (
	"bufio"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"sync"
	"time"

	"github.com/google/uuid"
)

// TTL is how long a confirmation can be used.
const TTL = 60 * time.Second

// Action is the change a confirmation is for.
type Action string

const (
	// EnableTerminal turns the terminal on.
	EnableTerminal Action = "enable_terminal"
	// AllowDeviceTerminal allows one device to use the terminal.
	AllowDeviceTerminal Action = "allow_device_terminal"
)

// maxOpen bounds the confirmations waiting to be used; the oldest goes first.
const maxOpen = 32

type grant struct {
	action  Action
	device  uuid.UUID
	expires time.Time
}

// Service holds the open confirmations and the desktop app's channel. The zero value takes no confirmation (no
// channel).
type Service struct {
	Now func() time.Time
	Log *slog.Logger

	mu        sync.Mutex
	grants    map[[sha256.Size]byte]grant
	connected bool
}

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

func (s *Service) log() *slog.Logger {
	if s.Log != nil {
		return s.Log
	}
	return slog.New(slog.DiscardHandler)
}

// Available reports whether the desktop app's channel is open, so confirmations can be made.
func (s *Service) Available() bool {
	if s == nil {
		return false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.connected
}

// issue makes a confirmation of action (for device, when the action names one).
func (s *Service) issue(action Action, device uuid.UUID) (string, time.Time, error) {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", time.Time{}, err
	}
	token := base64.RawURLEncoding.EncodeToString(raw)
	now := s.now()
	g := grant{action: action, device: device, expires: now.Add(TTL)}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.grants == nil {
		s.grants = map[[sha256.Size]byte]grant{}
	}
	for h, o := range s.grants {
		if !now.Before(o.expires) {
			delete(s.grants, h)
		}
	}
	for len(s.grants) >= maxOpen {
		var oldest [sha256.Size]byte
		var at time.Time
		for h, o := range s.grants {
			if at.IsZero() || o.expires.Before(at) {
				oldest, at = h, o.expires
			}
		}
		delete(s.grants, oldest)
	}
	s.grants[sha256.Sum256([]byte(token))] = g
	return token, g.expires, nil
}

// Take uses a confirmation up: true when token is an open, unexpired confirmation of action for device (uuid.Nil for
// an action without one). A token that does not match is used up as well, so a wrong guess costs it.
func (s *Service) Take(token string, action Action, device uuid.UUID) bool {
	if s == nil || token == "" || len(token) > 256 {
		return false
	}
	h := sha256.Sum256([]byte(token))
	s.mu.Lock()
	defer s.mu.Unlock()
	var found bool
	var g grant
	for k, o := range s.grants {
		if subtle.ConstantTimeCompare(k[:], h[:]) == 1 {
			found, g = true, o
			delete(s.grants, k)
		}
	}
	return found && g.action == action && g.device == device && s.now().Before(g.expires)
}

// request is one line the app sends on the channel.
type request struct {
	ID       json.RawMessage `json:"id"`
	Type     string          `json:"type"`
	Action   Action          `json:"action"`
	DeviceID *uuid.UUID      `json:"deviceId"`
}

type response struct {
	ID           json.RawMessage `json:"id"`
	Confirmation string          `json:"confirmation,omitempty"`
	ExpiresAt    *time.Time      `json:"expiresAt,omitempty"`
	Error        string          `json:"error,omitempty"`
}

// maxLine bounds one message on the channel.
const maxLine = 4096

// Serve answers the app's requests on its channel until it closes; confirmations can be made only while it is open.
// One JSON object per line: {"id", "type": "confirmation", "action", "deviceId"} is answered with {"id",
// "confirmation", "expiresAt"} or {"id", "error"}. The app sends it only after the person passed the system's prompt.
func (s *Service) Serve(ch io.ReadWriteCloser) {
	s.mu.Lock()
	s.connected = true
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		s.connected = false
		s.grants = nil
		s.mu.Unlock()
		_ = ch.Close()
	}()
	r := bufio.NewReaderSize(ch, maxLine)
	enc := json.NewEncoder(ch)
	for {
		line, err := r.ReadSlice('\n')
		if err != nil {
			if errors.Is(err, bufio.ErrBufferFull) {
				s.log().Warn("the desktop app's channel sent a line that is too long; closing it")
			} else if !errors.Is(err, io.EOF) {
				s.log().Warn("the desktop app's channel failed", "err", err)
			}
			return
		}
		if err := enc.Encode(s.answer(line)); err != nil {
			s.log().Warn("could not answer the desktop app", "err", err)
			return
		}
	}
}

func (s *Service) answer(line []byte) response {
	var req request
	if err := json.Unmarshal(line, &req); err != nil {
		return response{Error: "not a JSON object"}
	}
	out := response{ID: req.ID}
	if req.Type != "confirmation" {
		out.Error = "unknown type"
		return out
	}
	var device uuid.UUID
	switch req.Action {
	case EnableTerminal:
		if req.DeviceID != nil {
			out.Error = "enable_terminal names no device"
			return out
		}
	case AllowDeviceTerminal:
		if req.DeviceID == nil || *req.DeviceID == uuid.Nil {
			out.Error = "allow_device_terminal needs deviceId"
			return out
		}
		device = *req.DeviceID
	default:
		out.Error = "unknown action"
		return out
	}
	token, expires, err := s.issue(req.Action, device)
	if err != nil {
		out.Error = "could not make a confirmation"
		return out
	}
	s.log().Info("the person confirmed a change on this computer", "action", string(req.Action))
	out.Confirmation, out.ExpiresAt = token, &expires
	return out
}
