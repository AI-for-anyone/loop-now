package browserhost

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func frame(t *testing.T, v any) []byte {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	if err := binary.Write(&out, binary.LittleEndian, uint32(len(b))); err != nil {
		t.Fatal(err)
	}
	out.Write(b)
	return out.Bytes()
}

func replies(t *testing.T, out []byte) []map[string]any {
	t.Helper()
	var got []map[string]any
	r := bytes.NewReader(out)
	for r.Len() > 0 {
		b, err := readMessage(r)
		if err != nil {
			t.Fatalf("read a reply: %v", err)
		}
		var m map[string]any
		if err := json.Unmarshal(b, &m); err != nil {
			t.Fatalf("reply is not JSON: %q", b)
		}
		got = append(got, m)
	}
	return got
}

func TestServeAnswersTheConnection(t *testing.T) {
	dir := t.TempDir()
	if err := writeConnection(dir, Connection{Server: "http://127.0.0.1:8780", Key: "k-123"}); err != nil {
		t.Fatal(err)
	}
	in := append(frame(t, map[string]any{"type": "connection"}), frame(t, map[string]any{"type": "what"})...)
	var out bytes.Buffer
	if err := Serve(bytes.NewReader(in), &out, dir); err != nil {
		t.Fatalf("Serve: %v", err)
	}
	got := replies(t, out.Bytes())
	if len(got) != 2 {
		t.Fatalf("want two replies, got %v", got)
	}
	if got[0]["server"] != "http://127.0.0.1:8780" || got[0]["key"] != "k-123" || got[0]["error"] != nil {
		t.Fatalf("connection reply: %v", got[0])
	}
	if e, _ := got[1]["error"].(string); !strings.Contains(e, "what") {
		t.Fatalf("an unknown request should be answered with an error naming it: %v", got[1])
	}
}

func TestServeWithoutConnectionSaysSo(t *testing.T) {
	var out bytes.Buffer
	if err := Serve(bytes.NewReader(frame(t, map[string]any{"type": "connection"})), &out, t.TempDir()); err != nil {
		t.Fatalf("Serve: %v", err)
	}
	got := replies(t, out.Bytes())
	if len(got) != 1 || got[0]["key"] != nil {
		t.Fatalf("want one error reply, got %v", got)
	}
	if e, _ := got[0]["error"].(string); !strings.Contains(e, "Loop Now") {
		t.Fatalf("the error should tell the person to start Loop Now: %v", got[0])
	}
}

func TestServeRefusesAnOversizedMessage(t *testing.T) {
	var in bytes.Buffer
	_ = binary.Write(&in, binary.LittleEndian, uint32(maxRequest+1))
	in.WriteString("{}")
	if err := Serve(&in, io.Discard, t.TempDir()); err == nil {
		t.Fatal("a message longer than maxRequest should end the helper with an error")
	}
}

// The ID Chrome gives an unpacked build is the one the helper allows: it comes from the public key in the manifest.
func TestDevExtensionIDMatchesTheManifestKey(t *testing.T) {
	b, err := os.ReadFile(filepath.Join("..", "..", "extension", "static", "manifest.json"))
	if err != nil {
		t.Fatal(err)
	}
	var m struct {
		Key string `json:"key"`
	}
	if err := json.Unmarshal(b, &m); err != nil {
		t.Fatal(err)
	}
	der, err := base64.StdEncoding.DecodeString(m.Key)
	if err != nil || len(der) == 0 {
		t.Fatalf("manifest key is not base64: %v", err)
	}
	sum := sha256.Sum256(der)
	var id strings.Builder
	for _, c := range []byte(strings.ToLower(hexString(sum[:16]))) {
		if c >= 'a' {
			id.WriteByte('a' + 10 + (c - 'a'))
		} else {
			id.WriteByte('a' + (c - '0'))
		}
	}
	if id.String() != DevExtensionID {
		t.Fatalf("DevExtensionID is %s, the manifest key gives %s", DevExtensionID, id.String())
	}
}

func hexString(b []byte) string {
	const digits = "0123456789abcdef"
	out := make([]byte, 0, 2*len(b))
	for _, c := range b {
		out = append(out, digits[c>>4], digits[c&15])
	}
	return string(out)
}

func TestAllowedOrigins(t *testing.T) {
	got := AllowedOrigins()
	want := "chrome-extension://" + DevExtensionID + "/"
	found := false
	for _, o := range got {
		if !strings.HasPrefix(o, "chrome-extension://") || !strings.HasSuffix(o, "/") {
			t.Fatalf("origin %q is not chrome-extension://<id>/", o)
		}
		found = found || o == want
	}
	if !found {
		t.Fatalf("the development build's origin is missing: %v", got)
	}
	if StoreExtensionID != "" && len(got) != 2 {
		t.Fatalf("the store build's origin is missing: %v", got)
	}
}

// Chrome extension ids are 32 letters a to p; the store's comes from the Chrome Web Store item.
func TestExtensionIDs(t *testing.T) {
	for _, id := range []string{StoreExtensionID, DevExtensionID} {
		if len(id) != 32 || strings.Trim(id, "abcdefghijklmnop") != "" {
			t.Fatalf("%q is not a Chrome extension id", id)
		}
	}
	if StoreExtensionID == DevExtensionID {
		t.Fatal("the store item and the development build share an id")
	}
	if StoreURL() != "https://chromewebstore.google.com/detail/"+StoreExtensionID {
		t.Fatalf("store url %q", StoreURL())
	}
	if got := AllowedOrigins(); len(got) != 2 || got[0] != "chrome-extension://"+StoreExtensionID+"/" {
		t.Fatalf("allowed origins %v", got)
	}
}
