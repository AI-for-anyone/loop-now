package relay

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"strconv"
	"strings"
	"sync"
	"time"
)

// The relay calls this computer through its tunnel to open it for the signed-in account (the contract's "The signed
// call (relay → host)"): it signs each call with the host's relaySecret, an HMAC-SHA256 over the method, the path, a
// timestamp, a nonce and the body.
const (
	// PairingCodesPath is the one endpoint the relay calls: it asks for a one-time pairing code.
	PairingCodesPath = "/api/v1/relay/pairing-codes"
	HeaderTimestamp  = "X-Loop-Now-Relay-Timestamp"
	HeaderNonce      = "X-Loop-Now-Relay-Nonce"
	HeaderSignature  = "X-Loop-Now-Relay-Signature"
	// SignatureWindow is how far a call's timestamp may be from this computer's clock, either way.
	SignatureWindow = 2 * time.Minute
	// NonceMemory is how long the nonce of an accepted call is remembered (more than the whole clock window).
	NonceMemory = 5 * time.Minute
	// DefaultMaxNonces caps the nonces remembered at a time; only correctly signed calls add one.
	DefaultMaxNonces = 4096

	signaturePrefix = "loop-now-relay-v1"
	minNonce        = 16
	maxNonce        = 64
)

// Sign returns the X-Loop-Now-Relay-Signature of a call: the lowercase hex HMAC-SHA256, keyed with the secret's own
// UTF-8 bytes, of "loop-now-relay-v1", the method, the path, the timestamp and the nonce, each followed by a line
// feed, and then the raw body.
func Sign(secret, method, path, timestamp, nonce string, body []byte) string {
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(strings.Join([]string{signaturePrefix, method, path, timestamp, nonce, ""}, "\n")))
	mac.Write(body)
	return hex.EncodeToString(mac.Sum(nil))
}

// SignatureError says why a call that claims to come from the relay was refused.
type SignatureError struct{ Reason string }

func (e *SignatureError) Error() string { return e.Reason }

// Verifier checks the relay's signed calls and remembers the nonces of the accepted ones while their timestamp could
// still pass, so a call cannot be replayed.
type Verifier struct {
	Now func() time.Time
	// MaxNonces overrides DefaultMaxNonces (for tests).
	MaxNonces int

	mu   sync.Mutex
	seen map[string]time.Time // nonce -> when it can be forgotten
}

func (v *Verifier) now() time.Time {
	if v.Now != nil {
		return v.Now()
	}
	return time.Now()
}

func refused(reason string) error { return &SignatureError{Reason: reason} }

func validNonce(n string) bool {
	if len(n) < minNonce || len(n) > maxNonce {
		return false
	}
	for _, c := range n {
		if !(c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '-' || c == '_') {
			return false
		}
	}
	return true
}

func validSignature(sig string) bool {
	if len(sig) != 2*sha256.Size {
		return false
	}
	for _, c := range sig {
		if !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f') {
			return false
		}
	}
	return true
}

func validTimestamp(ts string) bool {
	if ts == "" || len(ts) > 12 {
		return false
	}
	for _, c := range ts {
		if c < '0' || c > '9' {
			return false
		}
	}
	return true
}

// Verify checks a call signed with secret: the three headers are there and well formed, the timestamp is within
// SignatureWindow of this computer's clock, the signature matches (compared in constant time), and the nonce was not
// seen in an accepted call in the last NonceMemory. Only an accepted call's nonce is remembered. The reason of a
// refusal is for this computer's log; the caller is told only that the call was refused.
func (v *Verifier) Verify(secret, method, path string, h interface{ Get(string) string }, body []byte) error {
	if secret == "" {
		return refused("This computer has no relay secret yet; it gets one when access from phones brings its tunnel up.")
	}
	ts, nonce, sig := h.Get(HeaderTimestamp), h.Get(HeaderNonce), h.Get(HeaderSignature)
	if ts == "" || nonce == "" || sig == "" {
		return refused("The call is not signed: " + HeaderTimestamp + ", " + HeaderNonce + " and " + HeaderSignature + " are required.")
	}
	if !validTimestamp(ts) {
		return refused(HeaderTimestamp + " must be Unix seconds in decimal.")
	}
	if !validNonce(nonce) {
		return refused(HeaderNonce + " must be 16 to 64 characters of A-Z, a-z, 0-9, - and _.")
	}
	if !validSignature(sig) {
		return refused(HeaderSignature + " must be 64 lowercase hex characters.")
	}
	sec, err := strconv.ParseInt(ts, 10, 64)
	if err != nil {
		return refused(HeaderTimestamp + " must be Unix seconds in decimal.")
	}
	now := v.now()
	at := time.Unix(sec, 0)
	if d := now.Sub(at); d > SignatureWindow || d < -SignatureWindow {
		return refused("The call's timestamp is more than 2 minutes away from this computer's clock.")
	}
	want := Sign(secret, method, path, ts, nonce, body)
	if !hmac.Equal([]byte(sig), []byte(want)) {
		return refused("The signature does not match.")
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	for n, until := range v.seen {
		if !now.Before(until) {
			delete(v.seen, n)
		}
	}
	if _, ok := v.seen[nonce]; ok {
		return refused("The call was already made once (its nonce was seen).")
	}
	limit := v.MaxNonces
	if limit <= 0 {
		limit = DefaultMaxNonces
	}
	if len(v.seen) >= limit {
		return refused("Too many calls from the relay in the last minutes; try again shortly.")
	}
	if v.seen == nil {
		v.seen = map[string]time.Time{}
	}
	v.seen[nonce] = now.Add(NonceMemory)
	return nil
}
