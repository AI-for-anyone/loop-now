package relay_test

import (
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"testing"
	"time"

	"loop-now/internal/server/relay"
)

// The shared vector of the relay contract (docs/api.md in loop-now-backend, "Relay calls to the host").
const (
	vectorSecret    = "lnr_AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"
	vectorTimestamp = "1795867200" // 2026-11-28T12:00:00Z
	vectorNonce     = "bm9uY2UtMDEyMzQ1Njc4OQ"
	vectorBody      = `{"deviceName":"iPhone · Safari"}`
	vectorSignature = "v1=JUnL9zHydW51pubz7k4amQyjp8t27eDnFQzk-qj8l4w"
	vectorEmptySig  = "v1=dkLm2pdMu975JbcbmT2SzMBiXSVOrnnXeG0-otFx1WE"
)

var vectorTime = time.Date(2026, 11, 28, 12, 0, 0, 0, time.UTC)

func TestSignMatchesTheSharedVectors(t *testing.T) {
	if got := relay.Sign(vectorSecret, http.MethodPost, relay.PairingCodesPath, vectorTimestamp, vectorNonce, []byte(vectorBody)); got != vectorSignature {
		t.Fatalf("signature = %s, the contract's vector is %s", got, vectorSignature)
	}
	if got := relay.Sign(vectorSecret, http.MethodPost, relay.PairingCodesPath, vectorTimestamp, vectorNonce, []byte(`{}`)); got != vectorEmptySig {
		t.Fatalf("signature of {} = %s, the contract's vector is %s", got, vectorEmptySig)
	}
}

func signedHeader(ts, nonce, sig string) http.Header {
	h := http.Header{}
	if ts != "" {
		h.Set(relay.HeaderTimestamp, ts)
	}
	if nonce != "" {
		h.Set(relay.HeaderNonce, nonce)
	}
	if sig != "" {
		h.Set(relay.HeaderSignature, sig)
	}
	return h
}

func verifierAt(at *time.Time) *relay.Verifier {
	return &relay.Verifier{Now: func() time.Time { return *at }}
}

func TestVerifyAcceptsTheSharedVector(t *testing.T) {
	now := vectorTime
	v := verifierAt(&now)
	if err := v.Verify(vectorSecret, http.MethodPost, relay.PairingCodesPath, signedHeader(vectorTimestamp, vectorNonce, vectorSignature), []byte(vectorBody)); err != nil {
		t.Fatalf("the contract's vector was refused: %v", err)
	}
}

func TestVerifyRefusesWhatIsNotSignedRight(t *testing.T) {
	body := []byte(vectorBody)
	cases := []struct {
		name           string
		secret, method string
		path           string
		body           []byte
		ts, nonce, sig string
	}{
		{name: "no secret yet", secret: "", ts: vectorTimestamp, nonce: vectorNonce, sig: vectorSignature},
		{name: "no timestamp", ts: "", nonce: vectorNonce, sig: vectorSignature},
		{name: "no nonce", ts: vectorTimestamp, nonce: "", sig: vectorSignature},
		{name: "no signature", ts: vectorTimestamp, nonce: vectorNonce, sig: ""},
		{name: "timestamp not decimal", ts: "1795867200.0", nonce: vectorNonce, sig: vectorSignature},
		{name: "timestamp with a sign", ts: "+1795867200", nonce: vectorNonce, sig: vectorSignature},
		{name: "nonce too short", ts: vectorTimestamp, nonce: "c2hvcnQ", sig: vectorSignature},
		{name: "nonce with a character outside base64url", ts: vectorTimestamp, nonce: "bm9uY2UtMDEyMzQ1Njc4O+", sig: vectorSignature},
		{name: "signature without its version", ts: vectorTimestamp, nonce: vectorNonce, sig: vectorSignature[3:]},
		{name: "signature of another version", ts: vectorTimestamp, nonce: vectorNonce, sig: "v2=" + vectorSignature[3:]},
		{name: "signature one character off", ts: vectorTimestamp, nonce: vectorNonce, sig: vectorSignature[:len(vectorSignature)-1] + "x"},
		{name: "another secret", secret: vectorSecret + "x", ts: vectorTimestamp, nonce: vectorNonce, sig: vectorSignature},
		{name: "another method", method: http.MethodPut, ts: vectorTimestamp, nonce: vectorNonce, sig: vectorSignature},
		{name: "another path", path: "/api/v1/device-pairings", ts: vectorTimestamp, nonce: vectorNonce, sig: vectorSignature},
		{name: "another body", body: []byte(`{"deviceName":"iPhone · Chrome"}`), ts: vectorTimestamp, nonce: vectorNonce, sig: vectorSignature},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			now := vectorTime
			v := verifierAt(&now)
			secret, method, path, b := vectorSecret, http.MethodPost, relay.PairingCodesPath, body
			if c.name == "no secret yet" || c.secret != "" {
				secret = c.secret
			}
			if c.method != "" {
				method = c.method
			}
			if c.path != "" {
				path = c.path
			}
			if c.body != nil {
				b = c.body
			}
			err := v.Verify(secret, method, path, signedHeader(c.ts, c.nonce, c.sig), b)
			var se *relay.SignatureError
			if !errors.As(err, &se) {
				t.Fatalf("Verify = %v, want a SignatureError", err)
			}
		})
	}
}

func TestVerifyKeepsTheClockWindow(t *testing.T) {
	for _, c := range []struct {
		skew time.Duration
		ok   bool
	}{{-120 * time.Second, true}, {120 * time.Second, true}, {-121 * time.Second, false}, {121 * time.Second, false}, {-time.Hour, false}} {
		t.Run(fmt.Sprint(c.skew), func(t *testing.T) {
			now := vectorTime
			v := verifierAt(&now)
			ts := strconv.FormatInt(vectorTime.Add(c.skew).Unix(), 10)
			sig := relay.Sign(vectorSecret, http.MethodPost, relay.PairingCodesPath, ts, vectorNonce, []byte(vectorBody))
			err := v.Verify(vectorSecret, http.MethodPost, relay.PairingCodesPath, signedHeader(ts, vectorNonce, sig), []byte(vectorBody))
			if c.ok && err != nil {
				t.Fatalf("a timestamp %v off was refused: %v", c.skew, err)
			}
			if !c.ok && err == nil {
				t.Fatalf("a timestamp %v off was accepted", c.skew)
			}
		})
	}
}

func TestVerifyRefusesAReplayedNonce(t *testing.T) {
	now := vectorTime
	v := verifierAt(&now)
	h := signedHeader(vectorTimestamp, vectorNonce, vectorSignature)
	if err := v.Verify(vectorSecret, http.MethodPost, relay.PairingCodesPath, h, []byte(vectorBody)); err != nil {
		t.Fatal(err)
	}
	now = now.Add(30 * time.Second)
	err := v.Verify(vectorSecret, http.MethodPost, relay.PairingCodesPath, h, []byte(vectorBody))
	var se *relay.SignatureError
	if !errors.As(err, &se) {
		t.Fatalf("a replayed call = %v, want a SignatureError", err)
	}
	// The same nonce with a fresh, correctly signed timestamp is still a replay.
	ts := strconv.FormatInt(now.Unix(), 10)
	sig := relay.Sign(vectorSecret, http.MethodPost, relay.PairingCodesPath, ts, vectorNonce, []byte(vectorBody))
	if err := v.Verify(vectorSecret, http.MethodPost, relay.PairingCodesPath, signedHeader(ts, vectorNonce, sig), []byte(vectorBody)); err == nil {
		t.Fatal("a nonce seen 30 seconds ago was accepted again with a new timestamp")
	}
}

func TestVerifyRemembersOnlyNoncesOfSignedCalls(t *testing.T) {
	now := vectorTime
	v := verifierAt(&now)
	// A wrong signature with the vector's nonce must not use the nonce up.
	bad := signedHeader(vectorTimestamp, vectorNonce, vectorSignature[:len(vectorSignature)-1]+"x")
	if err := v.Verify(vectorSecret, http.MethodPost, relay.PairingCodesPath, bad, []byte(vectorBody)); err == nil {
		t.Fatal("a wrong signature was accepted")
	}
	if err := v.Verify(vectorSecret, http.MethodPost, relay.PairingCodesPath, signedHeader(vectorTimestamp, vectorNonce, vectorSignature), []byte(vectorBody)); err != nil {
		t.Fatalf("the nonce of a refused call was used up: %v", err)
	}
}

func TestVerifyRefusesWhenTooManyNoncesAreOpen(t *testing.T) {
	now := vectorTime
	v := &relay.Verifier{Now: func() time.Time { return now }, MaxNonces: 2}
	sign := func(nonce string) error {
		ts := strconv.FormatInt(now.Unix(), 10)
		sig := relay.Sign(vectorSecret, http.MethodPost, relay.PairingCodesPath, ts, nonce, []byte(vectorBody))
		return v.Verify(vectorSecret, http.MethodPost, relay.PairingCodesPath, signedHeader(ts, nonce, sig), []byte(vectorBody))
	}
	for _, n := range []string{"bm9uY2UtYWFhYWFhYWFhYQ", "bm9uY2UtYmJiYmJiYmJiYg"} {
		if err := sign(n); err != nil {
			t.Fatal(err)
		}
	}
	if err := sign("bm9uY2UtY2NjY2NjY2NjYw"); err == nil {
		t.Fatal("a third nonce was accepted while two are remembered and MaxNonces is 2")
	}
	// Nonces are forgotten once no timestamp in the window can carry them again.
	now = now.Add(5 * time.Minute)
	if err := sign("bm9uY2UtY2NjY2NjY2NjYw"); err != nil {
		t.Fatalf("after 5 minutes the old nonces were still remembered: %v", err)
	}
}
