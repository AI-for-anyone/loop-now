package httpapi_test

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"loop-now/internal/server/drawingactions/drawingactionstest"
	"loop-now/internal/server/drawings"
	"loop-now/internal/server/httpapi"
)

func TestTheDrawingPicture(t *testing.T) {
	e := newEnv(t)
	program := e.api.DrawingActions.Program.(*drawingactionstest.Paper)
	d := decode[drawings.Drawing](t, e.expect(201, "POST", "/projects/"+e.dc.Project.ID.String()+"/drawings", map[string]any{"name": "Plan"}))
	path := "/drawings/" + d.ID.String() + "/picture.svg"
	get := func(status int, path string, headers ...string) (string, string) {
		t.Helper()
		code, body, h := e.do("GET", path, nil, headers...)
		if code != status {
			t.Fatalf("%s: %d %s", path, code, body)
		}
		if code < 400 && (h.Get("Content-Security-Policy") != httpapi.DrawingFilePolicy || h.Get("X-Content-Type-Options") != "nosniff" || h.Get("Cache-Control") != "private, no-cache" || h.Get("ETag") == "") {
			t.Errorf("%s: headers %v", path, h)
		}
		return string(body), h.Get("ETag")
	}
	body, light := get(200, path)
	if body != "<svg>0 dark false</svg>" {
		t.Errorf("an empty drawing: %q", body)
	}
	body, dark := get(200, path+"?theme=dark&at=1")
	if body != "<svg>0 dark true</svg>" || dark == light {
		t.Errorf("dark: %q, %s and light %s", body, dark, light)
	}

	// The browser asks whether it has changed: that needs no picture.
	made := len(program.Drawn)
	if _, tag := get(304, path, "If-None-Match", `"other", W/`+light); tag != light || len(program.Drawn) != made {
		t.Errorf("made %d more, tag %s", len(program.Drawn)-made, tag)
	}
	e.expect(200, "POST", "/drawings/"+d.ID.String()+"/changes", map[string]any{"clientId": "window-1", "elements": []any{rectangle("a", 1, false)}})
	if body, tag := get(200, path, "If-None-Match", light); body != "<svg>1 dark false</svg>" || tag == light {
		t.Errorf("after a change: %q %s", body, tag)
	}

	e.expect(422, "GET", path+"?theme=blue", nil, "X-Contract-Invalid-Request", "1")
	program.Fail = errors.New("no")
	if body, _ := get(500, path); !strings.Contains(body, "internal_error") {
		t.Errorf("a failure: %s", body)
	}
	program.Fail = nil
	_, tag := get(200, path)
	if err := os.WriteFile(filepath.Join(e.api.Drawings.ContextDir, "projects", e.dc.Project.ID.String(), "drawings", "Plan.excalidraw"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if body, _ := get(409, path, "If-None-Match", tag); !strings.Contains(body, "drawing_unreadable") {
		t.Errorf("an unreadable file: %s", body)
	}
}
