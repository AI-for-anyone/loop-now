package httpapi_test

import (
	"bytes"
	"encoding/base64"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"testing"

	"github.com/google/uuid"

	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/contracttest"
	"loop-now/internal/server/httpapi"
)

func pngOf(t *testing.T, width, height int, c color.Color) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, width, height))
	for x := range width {
		img.Set(x, x%height, c)
	}
	var b bytes.Buffer
	if err := png.Encode(&b, img); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

// The monsters the server takes are those of the contract, which a test of the console compares with its own.
func TestAgentFacesAreThoseOfTheContract(t *testing.T) {
	schema := contracttest.Load(t).Components.Schemas["AgentFace"].Value
	for property, known := range map[string][]string{"kind": apitypes.AgentFaceKinds, "color": apitypes.AgentFaceColors} {
		enum := schema.Properties[property].Value.Enum
		if len(enum) != len(known) {
			t.Errorf("%s: %v, the contract has %v", property, known, enum)
			continue
		}
		for i, one := range enum {
			if one != known[i] {
				t.Errorf("%s: %q, the contract has %q", property, known[i], one)
			}
		}
	}
}

func TestAgentAvatar(t *testing.T) {
	e := newEnv(t)
	agent, a := e.newAgent("ds")
	other, b := e.newAgent("web")
	before := string(e.expect(200, "GET", a, nil))
	list := func() map[uuid.UUID]apitypes.AgentAvatar {
		t.Helper()
		out := map[uuid.UUID]apitypes.AgentAvatar{}
		for _, one := range decode[apitypes.AgentAvatarList](t, e.expect(200, "GET", "/agent-avatars", nil)).Avatars {
			if (one.Face == nil) == (one.Picture == nil) {
				t.Errorf("not exactly one of face and picture: %+v", one)
			}
			out[one.AgentID] = one
		}
		return out
	}
	if got := list(); len(got) != 0 {
		t.Fatalf("nothing was chosen: %+v", got)
	}

	// Another monster.
	got := decode[apitypes.AgentAvatar](t, e.expect(200, "PUT", a+"/avatar", map[string]any{"face": map[string]any{"kind": "cat", "color": "sky"}}))
	if got.AgentID != agent.ID || got.Face == nil || *got.Face != (apitypes.AgentFace{Kind: "cat", Color: "sky"}) || got.Picture != nil {
		t.Fatalf("%+v", got)
	}
	e.expectError(404, "not_found", "GET", a+"/avatar/picture", nil)
	invalid := []string{"X-Contract-Invalid-Request", "1"}
	for _, body := range []any{map[string]any{}, map[string]any{"face": "cat"}, map[string]any{"face": map[string]any{"kind": "cat"}}, map[string]any{"face": map[string]any{"kind": "whale", "color": "sky"}},
		map[string]any{"face": map[string]any{"kind": "cat", "color": "gold"}}, map[string]any{"face": nil, "picture": nil}} {
		e.expect(422, "PUT", a+"/avatar", body, invalid...)
	}

	// A picture, of each type.
	red := pngOf(t, 256, 256, color.RGBA{255, 0, 0, 255})
	var photo bytes.Buffer
	if err := jpeg.Encode(&photo, image.NewRGBA(image.Rect(0, 0, 64, 64)), nil); err != nil {
		t.Fatal(err)
	}
	versions := map[string]bool{}
	for _, p := range []struct {
		mime string
		data []byte
	}{{"image/jpeg", photo.Bytes()}, {"image/png", pngOf(t, 1024, 1024, color.Black)}, {"image/png", red}} {
		got = decode[apitypes.AgentAvatar](t, e.expect(200, "PUT", a+"/avatar/picture", p.data, "Content-Type", p.mime))
		if got.Face != nil || got.Picture == nil || versions[got.Picture.Version] {
			t.Fatalf("%+v after %v", got, versions)
		}
		versions[got.Picture.Version] = true
		for v, cache := range map[string]string{"?v=" + got.Picture.Version: "private, max-age=31536000, immutable", "": "no-cache", "?v=0123456789abcdef": "no-cache"} {
			code, data, h := e.do("GET", a+"/avatar/picture"+v, nil)
			if code != 200 || !bytes.Equal(data, p.data) || h.Get("Content-Type") != p.mime || h.Get("Cache-Control") != cache || h.Get("X-Content-Type-Options") != "nosniff" {
				t.Fatalf("picture%s: %d, %d bytes, %v", v, code, len(data), h)
			}
		}
	}
	version := got.Picture.Version
	webp, _ := base64.StdEncoding.DecodeString("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA")
	for name, p := range map[string]struct {
		mime string
		data []byte
		code int
	}{
		"not square":    {"image/png", pngOf(t, 256, 255, color.Black), 422},
		"small":         {"image/png", pngOf(t, 63, 63, color.Black), 422},
		"small webp":    {"image/webp", webp, 422},
		"wide":          {"image/png", pngOf(t, 1025, 1025, color.Black), 422},
		"another type":  {"image/jpeg", red, 422},
		"half":          {"image/png", red[:len(red)/2], 422},
		"nothing":       {"image/png", []byte{}, 422},
		"heavy":         {"image/png", append(bytes.Clone(red), make([]byte, 512<<10)...), 413},
		"not a picture": {"image/png", []byte("<html>"), 422},
	} {
		if code, body, _ := e.do("PUT", a+"/avatar/picture", p.data, "Content-Type", p.mime, "X-Contract-Invalid-Request", "1"); code != p.code {
			t.Errorf("%s: %d %s, want %d", name, code, body, p.code)
		}
	}
	e.expect(422, "PUT", a+"/avatar/picture", []byte("<svg/>"), "Content-Type", "image/svg+xml", "X-Contract-Invalid-Request", "1")
	if got := list(); len(got) != 1 || got[agent.ID].Picture == nil || got[agent.ID].Picture.Version != version {
		t.Fatalf("what cannot be an avatar leaves the old one: %+v", got)
	}
	if after := string(e.expect(200, "GET", a, nil)); after != before {
		t.Fatalf("the Agent changed with its avatar:\n%s\n%s", before, after)
	}

	// A deleted Agent keeps it; the other goes back to its own.
	e.expect(200, "PUT", b+"/avatar", map[string]any{"face": map[string]any{"kind": "bull", "color": "slate"}})
	if got := list(); len(got) != 2 || got[other.ID].Face == nil {
		t.Fatalf("%+v", got)
	}
	got = decode[apitypes.AgentAvatar](t, e.expect(200, "PUT", b+"/avatar", map[string]any{"face": nil}))
	if got != (apitypes.AgentAvatar{AgentID: other.ID}) {
		t.Fatalf("its own again: %+v", got)
	}
	e.expect(204, "DELETE", a, nil)
	if got := list(); len(got) != 1 || got[agent.ID].Picture == nil {
		t.Fatalf("%+v", got)
	}
	e.expect(200, "GET", a+"/avatar/picture?v="+version, nil)
	e.expectError(404, "not_found", "PUT", a+"/avatar", map[string]any{"face": nil})
	if code, body, _ := e.do("PUT", a+"/avatar/picture", red, "Content-Type", "image/png"); code != 404 {
		t.Fatalf("a deleted Agent: %d %s", code, body)
	}
	e.expectError(404, "not_found", "GET", "/agents/"+uuid.NewString()+"/avatar/picture", nil)
}

// What can go wrong is tried in internal/server/webpicture; here is what the console gets.
func TestFetchAvatarPicture(t *testing.T) {
	e := newEnv(t)
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 195 41"><script>alert(1)</script></svg>`
	site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/logo.svg" {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write([]byte(svg))
	}))
	defer site.Close()
	fetch := func(address string) map[string]any { return map[string]any{"url": address} }
	e.expectError(422, "picture_address_not_allowed", "POST", "/agent-avatars/fetch", fetch(site.URL+"/logo.svg"))

	e.api.WebPictures.Allowed = func(netip.Addr) bool { return true }
	e.api.WebPictures.Proxy = func(*http.Request) (*url.URL, error) { return nil, nil }
	code, data, h := e.do("POST", "/agent-avatars/fetch", fetch(site.URL+"/logo.svg"))
	if code != 200 || string(data) != svg || h.Get("Content-Type") != "image/svg+xml" || h.Get("Content-Security-Policy") != httpapi.DrawingFilePolicy || h.Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("%d %s %v", code, data, h)
	}
	e.expectError(422, "picture_refused", "POST", "/agent-avatars/fetch", fetch(site.URL+"/none.png"))
	e.expectError(422, "validation_failed", "POST", "/agent-avatars/fetch", fetch("a whale"))
}
