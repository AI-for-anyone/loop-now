package browser

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/apperr"
)

// How the extension found this server, as its hello says.
const (
	SourceFolder     = "folder"
	SourcePairing    = "pairing"
	SourceNativeHost = "nativeHost"
)

func knownSource(s string) string {
	switch s {
	case SourceFolder, SourcePairing, SourceNativeHost:
		return s
	}
	return ""
}

// PairPath is where the extension trades a pairing code for its key, on the console port.
const PairPath = "/browser-extension/v1/pair"

// A pairing code lasts pairingTTL and pairingTries wrong tries; one is open at a time.
const (
	pairingTTL   = 10 * time.Minute
	pairingTries = 5
	// pairingAlphabet has no 0/O, 1/I/L or U, which read alike or spell words.
	pairingAlphabet = "23456789ABCDEFGHJKMNPQRSTVWXYZ"
	pairingLen      = 8
)

type pairingCode struct {
	code    string // pairingLen letters, without the dash
	expires time.Time
	misses  int
}

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

// NewPairingCode makes the one-time code the person enters in the extension's popup; it replaces the code before.
func (s *Service) NewPairingCode() (apitypes.BrowserPairingCode, error) {
	if s.Key == "" {
		return apitypes.BrowserPairingCode{}, apperr.NotFound("Browser extension")
	}
	var raw [pairingLen]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return apitypes.BrowserPairingCode{}, err
	}
	code := make([]byte, pairingLen)
	for i, b := range raw {
		// 256 is not a multiple of the alphabet's length; the slight lean to the first letters does not matter for a
		// code that works 5 tries for 10 minutes.
		code[i] = pairingAlphabet[int(b)%len(pairingAlphabet)]
	}
	p := &pairingCode{code: string(code), expires: s.now().Add(pairingTTL)}
	s.mu.Lock()
	s.pairing = p
	s.mu.Unlock()
	s.log().Info("made a browser extension pairing code", "expires", p.expires)
	return apitypes.BrowserPairingCode{Code: p.code[:4] + "-" + p.code[4:], Server: s.Server, ExpiresAt: p.expires.UTC()}, nil
}

// normalizeCode drops what people type around a code (spaces, dashes) and its case.
func normalizeCode(c string) string {
	var b strings.Builder
	for _, r := range strings.ToUpper(c) {
		if r != ' ' && r != '-' && r != '\t' {
			b.WriteRune(r)
		}
	}
	return b.String()
}

var errWrongCode = errors.New("That code does not work: it is wrong, used or older than 10 minutes. Make a new one in Loop Now › Settings › Browser.")

// trade gives the key for the open code, once.
func (s *Service) trade(code string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	p := s.pairing
	if p == nil || !s.now().Before(p.expires) {
		s.pairing = nil
		return "", errWrongCode
	}
	if subtle.ConstantTimeCompare([]byte(normalizeCode(code)), []byte(p.code)) != 1 {
		p.misses++
		if p.misses >= pairingTries {
			s.pairing = nil
		}
		return "", errWrongCode
	}
	s.pairing = nil
	return s.Key, nil
}

// ServePair is PairPath: an extension page (Origin chrome-extension://…) trades the open pairing code for the key.
func (s *Service) ServePair(w http.ResponseWriter, r *http.Request) {
	writeJSON := func(status int, v any) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(v)
	}
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		writeJSON(http.StatusMethodNotAllowed, map[string]string{"error": "Use POST."})
		return
	}
	if !strings.HasPrefix(r.Header.Get("Origin"), "chrome-extension://") {
		writeJSON(http.StatusForbidden, map[string]string{"error": "Only Loop Now's Chrome extension pairs here."})
		return
	}
	var in struct {
		Code string `json:"code"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 4<<10)).Decode(&in); err != nil {
		writeJSON(http.StatusBadRequest, map[string]string{"error": "The request is not {\"code\": \"…\"}."})
		return
	}
	key, err := s.trade(in.Code)
	if err != nil {
		s.log().Warn("refused a browser extension pairing code", "origin", r.Header.Get("Origin"))
		writeJSON(http.StatusForbidden, map[string]string{"error": err.Error()})
		return
	}
	s.log().Info("paired the browser extension with a code", "origin", r.Header.Get("Origin"))
	writeJSON(http.StatusOK, map[string]string{"key": key})
}
