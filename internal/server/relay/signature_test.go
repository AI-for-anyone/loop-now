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

// The test vectors of the relay contract (docs/api.md in loop-now-backend, "The signed call (relay → host)").
const (
	vectorSecret    = "lnr_AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"
	vectorTimestamp = "1795852800" // 2026-11-28T08:00:00Z
	vectorNonce     = "AAECAwQFBgcICQoLDA0ODw"
	vectorBody      = `{"deviceName":"iPhone · Safari"}`
	vectorSignature = "2c37206b8ed9f951486f799611b310f669a49c69fb55aefc416d1a553e274ae8"
)

var vectorTime = time.Date(2026, 11, 28, 8, 0, 0, 0, time.UTC)

func TestSignMatchesTheContractsVectors(t *testing.T) {
	for _, c := range []struct{ body, want string }{
		{vectorBody, vectorSignature},
		{`{"deviceName":"Device"}`, "45e03384519bd2cf90a191e8abee3109a9577e66e7fe59084c9dcd5415b7f5b1"},
		{"", "27444d1cea3e2a0e388fdb1cb2e13eab69fc4b3acd78b1ddbf12edec0dad8901"},
	} {
		if got := relay.Sign(vectorSecret, http.MethodPost, relay.PairingCodesPath, vectorTimestamp, vectorNonce, []byte(c.body)); got != c.want {
			t.Errorf("signature of %q = %s, the contract's vector is %s", c.body, got, c.want)
		}
	}
}

func TestSignChangesWithEveryPart(t *testing.T) {
	sign := relay.Sign(vectorSecret, http.MethodPost, relay.PairingCodesPath, vectorTimestamp, vectorNonce, []byte(vectorBody))
	for name, other := range map[string]string{
		"secret":    relay.Sign(vectorSecret+"x", http.MethodPost, relay.PairingCodesPath, vectorTimestamp, vectorNonce, []byte(vectorBody)),
		"method":    relay.Sign(vectorSecret, http.MethodPut, relay.PairingCodesPath, vectorTimestamp, vectorNonce, []byte(vectorBody)),
		"path":      relay.Sign(vectorSecret, http.MethodPost, "/api/v1/device-pairings", vectorTimestamp, vectorNonce, []byte(vectorBody)),
		"timestamp": relay.Sign(vectorSecret, http.MethodPost, relay.PairingCodesPath, "1795852801", vectorNonce, []byte(vectorBody)),
		"nonce":     relay.Sign(vectorSecret, http.MethodPost, relay.PairingCodesPath, vectorTimestamp, "AAECAwQFBgcICQoLDA0ODx", []byte(vectorBody)),
		"body":      relay.Sign(vectorSecret, http.MethodPost, relay.PairingCodesPath, vectorTimestamp, vectorNonce, []byte(vectorBody+" ")),
	} {
		if other == sign {
			t.Errorf("another %s gives the same signature", name)
		}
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

func TestVerifyAcceptsTheContractsVector(t *testing.T) {
	now := vectorTime
	v := verifierAt(&now)
	if err := v.Verify(vectorSecret, http.MethodPost, relay.PairingCodesPath, signedHeader(vectorTimestamp, vectorNonce, vectorSignature), []byte(vectorBody)); err != nil {
		t.Fatalf("the contract's vector was refused: %v", err)
	}
}

func TestVerifyRefusesWhatIsNotSignedRight(t *testing.T) {
	cases := []struct {
		name           string
		secret, method string
		path           string
		body           []byte
		ts, nonce, sig string
	}{
		{name: "no secret yet", secret: "-", ts: vectorTimestamp, nonce: vectorNonce, sig: vectorSignature},
		{name: "no timestamp", ts: "", nonce: vectorNonce, sig: vectorSignature},
		{name: "no nonce", ts: vectorTimestamp, nonce: "", sig: vectorSignature},
		{name: "no signature", ts: vectorTimestamp, nonce: vectorNonce, sig: ""},
		{name: "timestamp not decimal", ts: "1795852800.0", nonce: vectorNonce, sig: vectorSignature},
		{name: "timestamp with a sign", ts: "+1795852800", nonce: vectorNonce, sig: vectorSignature},
		{name: "timestamp of 13 digits", ts: "0001795852800", nonce: vectorNonce, sig: vectorSignature},
		{name: "nonce too short", ts: vectorTimestamp, nonce: "AAECAwQFBgcICQo", sig: vectorSignature},
		{name: "nonce too long", ts: vectorTimestamp, nonce: vectorNonce + vectorNonce + vectorNonce, sig: vectorSignature},
		{name: "nonce with a character outside base64url", ts: vectorTimestamp, nonce: "AAECAwQFBgcICQoLDA0OD+", sig: vectorSignature},
		{name: "signature in upper case", ts: vectorTimestamp, nonce: vectorNonce, sig: "2C37206B8ED9F951486F799611B310F669A49C69FB55AEFC416D1A553E274AE8"},
		{name: "signature too short", ts: vectorTimestamp, nonce: vectorNonce, sig: vectorSignature[:63]},
		{name: "signature one character off", ts: vectorTimestamp, nonce: vectorNonce, sig: vectorSignature[:63] + "9"},
		{name: "another secret", secret: vectorSecret + "x", ts: vectorTimestamp, nonce: vectorNonce, sig: vectorSignature},
		{name: "another method", method: http.MethodPut, ts: vectorTimestamp, nonce: vectorNonce, sig: vectorSignature},
		{name: "another path", path: "/api/v1/device-pairings", ts: vectorTimestamp, nonce: vectorNonce, sig: vectorSignature},
		{name: "another body", body: []byte(`{"deviceName":"iPhone · Chrome"}`), ts: vectorTimestamp, nonce: vectorNonce, sig: vectorSignature},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			now := vectorTime
			v := verifierAt(&now)
			secret, method, path, b := vectorSecret, http.MethodPost, relay.PairingCodesPath, []byte(vectorBody)
			switch c.secret {
			case "":
			case "-":
				secret = ""
			default:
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

func TestVerifyRefusesARepeatedNonce(t *testing.T) {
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
	// The same nonce with a fresh, correctly signed timestamp is refused for 5 minutes.
	now = vectorTime.Add(4*time.Minute + 59*time.Second)
	ts := strconv.FormatInt(now.Unix(), 10)
	sig := relay.Sign(vectorSecret, http.MethodPost, relay.PairingCodesPath, ts, vectorNonce, []byte(vectorBody))
	if err := v.Verify(vectorSecret, http.MethodPost, relay.PairingCodesPath, signedHeader(ts, vectorNonce, sig), []byte(vectorBody)); err == nil {
		t.Fatal("a nonce accepted 4:59 ago was accepted again")
	}
}

func TestVerifyRemembersOnlyNoncesOfSignedCalls(t *testing.T) {
	now := vectorTime
	v := verifierAt(&now)
	// A wrong signature with the vector's nonce must not use the nonce up.
	bad := signedHeader(vectorTimestamp, vectorNonce, vectorSignature[:63]+"9")
	if err := v.Verify(vectorSecret, http.MethodPost, relay.PairingCodesPath, bad, []byte(vectorBody)); err == nil {
		t.Fatal("a wrong signature was accepted")
	}
	if err := v.Verify(vectorSecret, http.MethodPost, relay.PairingCodesPath, signedHeader(vectorTimestamp, vectorNonce, vectorSignature), []byte(vectorBody)); err != nil {
		t.Fatalf("the nonce of a refused call was used up: %v", err)
	}
}

func TestVerifyRefusesWhenTooManyNoncesAreRemembered(t *testing.T) {
	now := vectorTime
	v := &relay.Verifier{Now: func() time.Time { return now }, MaxNonces: 2}
	sign := func(nonce string) error {
		ts := strconv.FormatInt(now.Unix(), 10)
		sig := relay.Sign(vectorSecret, http.MethodPost, relay.PairingCodesPath, ts, nonce, []byte(vectorBody))
		return v.Verify(vectorSecret, http.MethodPost, relay.PairingCodesPath, signedHeader(ts, nonce, sig), []byte(vectorBody))
	}
	for _, n := range []string{"nonce-aaaaaaaaaaaaaaaa", "nonce-bbbbbbbbbbbbbbbb"} {
		if err := sign(n); err != nil {
			t.Fatal(err)
		}
	}
	if err := sign("nonce-cccccccccccccccc"); err == nil {
		t.Fatal("a third nonce was accepted while two are remembered and MaxNonces is 2")
	}
	// Nonces are forgotten after 5 minutes.
	now = now.Add(5*time.Minute + time.Second)
	if err := sign("nonce-cccccccccccccccc"); err != nil {
		t.Fatalf("after 5 minutes the old nonces were still remembered: %v", err)
	}
}
