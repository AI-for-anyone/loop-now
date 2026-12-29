package drawings

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"
)

// el is an element as the editor writes it, with extra fields.
func el(id string, version int, extra string) string {
	if extra != "" {
		extra = "," + extra
	}
	return fmt.Sprintf(`{"id":%q,"type":"rectangle","version":%d,"versionNonce":%d,"index":"a%s","isDeleted":false,"updated":1%s}`, id, version, version*10, id, extra)
}

func gone(id string, version int, updated time.Time) string {
	return fmt.Sprintf(`{"id":%q,"type":"rectangle","version":%d,"index":"a%s","isDeleted":true,"updated":%d}`, id, version, id, updated.UnixMilli())
}

func drawingFile(elements ...string) []byte {
	return []byte(`{"type":"excalidraw","version":2,"source":"x","elements":[` + strings.Join(elements, ",") + `],"appState":{"viewBackgroundColor":"#ffffff"},"files":{}}`)
}

func mustParse(t *testing.T, data []byte) *scene {
	t.Helper()
	sc, err := parseScene(data, time.Now())
	if err != nil {
		t.Fatalf("%v: %.200s", err, data)
	}
	return sc
}

func ids(list []*element) []string {
	out := []string{}
	for _, e := range list {
		out = append(out, e.id)
	}
	return out
}

// field reads one field of an element's JSON.
func field(t *testing.T, e *element, name string) any {
	t.Helper()
	if e == nil {
		t.Fatalf("no element to read %s of", name)
	}
	var m map[string]any
	if err := json.Unmarshal(e.raw, &m); err != nil {
		t.Fatal(err)
	}
	return m[name]
}

// What is written can be read again, elements stay as the editor wrote them, and a person or an Agent can read it: an
// element is a line.
func TestSceneWrittenAndRead(t *testing.T) {
	odd := `{"id":"b","type":"text","version":3,"index":"a1","text":"<b> & \u4f60 ✓","customData":{"n":1.50},"isDeleted":false}`
	sc := mustParse(t, drawingFile(odd, el("0", 1, `"fileId":"f1"`)))
	sc.elements["x"] = mustElement(t, gone("x", 4, time.Now()))
	sc.pictures["f1"] = mustPicture(t, "f1", `{"mimeType":"image/png","id":"f1","dataURL":"data:image/png;base64,iVBORw0KGgo=","created":5}`)
	data := sc.encode()
	if !json.Valid(data) || !strings.Contains(string(data), "\n    "+odd) {
		t.Fatalf("each element on a line of its own, unchanged:\n%s", data)
	}
	var file struct {
		Type     string
		Version  int
		Elements []struct{ ID string }
		Files    map[string]struct{ DataURL string }
	}
	if err := json.Unmarshal(data, &file); err != nil || file.Type != "excalidraw" || file.Version != 2 || len(file.Elements) != 2 || file.Elements[0].ID != "0" || file.Files["f1"].DataURL == "" {
		t.Fatalf("a standard file without the deleted element, in the order of index: %+v %v", file, err)
	}
	again := mustParse(t, data)
	if len(again.elements) != 3 || !again.elements["x"].deleted || again.live() != 2 || string(again.encode()) != string(data) {
		t.Fatalf("read again: %s", again.encode())
	}
}

// Only what is a drawing is read as one.
func TestWhatIsNoDrawing(t *testing.T) {
	whole := drawingFile(el("0", 1, ""))
	for name, data := range map[string][]byte{
		"empty": nil, "half written": whole[:len(whole)/2], "text": []byte("hello"), "no object": []byte("[]"), "null": []byte("null"),
		"no elements": []byte(`{"type":"excalidraw","appState":{}}`), "elements that are no list": []byte(`{"elements":{}}`), "two objects": append(slices.Clone(whole), whole...),
	} {
		if _, err := parseScene(data, time.Now()); !errors.Is(err, errUnreadable) {
			t.Errorf("%s: %v", name, err)
		}
	}
	many := make([]string, MaxElements+1)
	for i := range many {
		many[i] = fmt.Sprintf(`{"id":"%d","type":"line","version":1}`, i)
	}
	if _, err := parseScene(drawingFile(many...), time.Now()); !errors.Is(err, errTooLarge) {
		t.Errorf("more elements than allowed: %v", err)
	}
	if _, err := parseScene(drawingFile(many[1:]...), time.Now()); err != nil {
		t.Errorf("as many as allowed: %v", err)
	}
}

// Elements written by hand or by a program that knows little of the format are kept: what is missing is filled in, the
// same way every time, and the order of the file is the order of the drawing.
func TestElementsWithMissingParts(t *testing.T) {
	data := []byte(`{"elements":[{"type":"rectangle","x":1},{"id":"b","type":"text","version":"7","index":null,"isDeleted":null},{"id":"b","type":"line","version":2.5},
		{"id":"c","type":"arrow","version":3,"index":"a0","updated":"now","versionNonce":"x"},{"id":"d","type":"ellipse"},{"type":""},{"id":"q"},null,7]}`)
	sc := mustParse(t, data)
	list := sc.sorted(false)
	if len(list) != 5 {
		t.Fatalf("5 usable elements: %q", ids(list))
	}
	var types []any
	for _, e := range list {
		types = append(types, field(t, e, "type"))
		if e.version < 1 || e.index == "" || e.id == "" || field(t, e, "version") != float64(e.version) || field(t, e, "index") != e.index || field(t, e, "id") != e.id {
			t.Errorf("not filled in: %s", e.raw)
		}
	}
	if fmt.Sprint(types) != "[rectangle text line arrow ellipse]" {
		t.Errorf("the order of the file: %v", types)
	}
	if c := sc.elements["c"]; c.index != "a0" || c.version != 3 || field(t, c, "updated") != nil {
		t.Errorf("what is usable stays: %s", c.raw)
	}
	if string(mustParse(t, data).encode()) != string(sc.encode()) {
		t.Error("the same file is read the same way every time")
	}
}

// Settings and pictures that are none are left out.
func TestSettingsAndPicturesOfAFile(t *testing.T) {
	sc := mustParse(t, []byte(`{"elements":[],"appState":{"viewBackgroundColor":"#fff","gridSize":null,"gridStep":"5","gridModeEnabled":1,"lockedMultiSelections":{"a":true},"theme":"dark"},
		"files":{"a":{"mimeType":"image/png","dataURL":"data:image/png;base64,AAAA"},"b":{"mimeType":"text/html","dataURL":"data:text/html,<script>"},"c":{"mimeType":"image/png"},"d":7,
		"e":{"mimeType":"image/svg+xml","dataURL":"data:image/svg+xml;utf8,%3Csvg%2F%3E"}}}`))
	if got, _ := json.Marshal(sc.appState); string(got) != `{"gridSize":null,"lockedMultiSelections":{"a":true},"viewBackgroundColor":"#fff"}` {
		t.Errorf("settings: %s", got)
	}
	if len(sc.pictures) != 2 {
		t.Fatalf("pictures: %v", sc.pictures)
	}
	if mime, data, err := sc.pictures["e"].decode(); err != nil || mime != "image/svg+xml" || string(data) != "<svg/>" {
		t.Errorf("a picture without base64: %s %q %v", mime, data, err)
	}
	if mime, data, err := sc.pictures["a"].decode(); err != nil || mime != "image/png" || len(data) != 3 {
		t.Errorf("a picture: %s %q %v", mime, data, err)
	}
}

// The editor's own rule: the higher version wins, with the same version the lower nonce.
func TestWhichStateIsNewer(t *testing.T) {
	at := func(version, nonce int) *element {
		return mustElement(t, fmt.Sprintf(`{"id":"a","type":"line","version":%d,"versionNonce":%d}`, version, nonce))
	}
	if !newer(at(1, 5), nil) || !newer(at(2, 9), at(1, 1)) || newer(at(1, 1), at(2, 9)) || !newer(at(2, 1), at(2, 5)) || newer(at(2, 5), at(2, 1)) || newer(at(2, 5), at(2, 5)) {
		t.Error("the rule of merging")
	}
}

// A drawing that would be too large drops what was deleted first, the oldest first, so deleting always helps.
func TestRoomInALargeDrawing(t *testing.T) {
	now := time.Now()
	big := func(id string) *picture {
		return mustPicture(t, id, fmt.Sprintf(`{"mimeType":"image/png","dataURL":"data:image/png;base64,%s","created":%d}`, strings.Repeat("A", 4000), now.UnixMilli()))
	}
	sc := mustParse(t, drawingFile(el("0", 1, `"fileId":"live"`)))
	sc.elements["old"] = mustElement(t, `{"id":"old","type":"image","version":2,"isDeleted":true,"fileId":"p1","updated":1}`)
	sc.elements["new"] = mustElement(t, `{"id":"new","type":"image","version":2,"isDeleted":true,"fileId":"p2","updated":2}`)
	sc.pictures = map[string]*picture{"live": big("live"), "p1": big("p1"), "p2": big("p2"), "just": big("just")}

	fits := sc.clone()
	if data, err := fits.fit(1<<20, now); err != nil || len(fits.pictures) != 4 || len(data) == 0 {
		t.Fatalf("nothing goes while there is room: %v %v", fits.pictures, err)
	}
	tight := sc.clone()
	if _, err := tight.fit(13500, now); err != nil || tight.elements["old"] != nil || tight.pictures["p1"] != nil || tight.elements["new"] == nil || tight.pictures["p2"] == nil {
		t.Fatalf("the element deleted first goes, with its picture: %v", err)
	}
	if _, err := sc.clone().fit(8000, now); !errors.Is(err, errTooLarge) {
		t.Fatalf("a picture in use and one just sent stay: %v", err)
	}
	if _, err := sc.clone().fit(8000, now.Add(time.Hour)); err != nil {
		t.Fatalf("a picture nobody used for an hour goes: %v", err)
	}
}

// Deleted elements go after 24 hours, and pictures that no element shows with them.
func TestSweep(t *testing.T) {
	now := time.Now()
	sc := mustParse(t, drawingFile(el("0", 1, "")))
	sc.elements["old"] = mustElement(t, gone("old", 1, now.Add(-25*time.Hour)))
	sc.elements["new"] = mustElement(t, strings.Replace(gone("new", 1, now.Add(-23*time.Hour)), `"type"`, `"fileId":"shown","type"`, 1))
	for id, created := range map[string]time.Time{"shown": now.Add(-100 * time.Hour), "sent": now.Add(-time.Hour), "forgotten": now.Add(-25 * time.Hour)} {
		sc.pictures[id] = mustPicture(t, id, fmt.Sprintf(`{"mimeType":"image/png","dataURL":"data:image/png;base64,AAAA","created":%d}`, created.UnixMilli()))
	}
	purged := sc.sweep(now)
	if !slices.Equal(purged, []string{"old"}) || len(sc.elements) != 2 || sc.pictures["forgotten"] != nil || len(sc.pictures) != 2 {
		t.Errorf("purged %q, left %v %v", purged, sc.elements, sc.pictures)
	}
}

func mustElement(t *testing.T, raw string) *element {
	t.Helper()
	e, err := parseElement(json.RawMessage(raw))
	if err != nil {
		t.Fatalf("%s: %v", raw, err)
	}
	return e
}

func mustPicture(t *testing.T, id, raw string) *picture {
	t.Helper()
	p := parsePicture(id, json.RawMessage(raw), time.Now())
	if p == nil {
		t.Fatalf("no picture: %s", raw)
	}
	return p
}

// An element of a change has to be whole; unlike in a file, nothing is filled in.
func TestElementsOfAChange(t *testing.T) {
	for _, raw := range []string{`null`, `7`, `{}`, `{"id":"","type":"line","version":1}`, `{"id":"a","version":1}`, `{"id":"a","type":"line"}`, `{"id":"a","type":"line","version":-1}`,
		`{"id":"a","type":"line","version":1.5}`, `{"id":"a","type":"line","version":"1"}`, `{"id":"a","type":"line","version":1,"versionNonce":"x"}`, `{"id":"a","type":"line","version":1,"index":3}`,
		`{"id":"a","type":"line","version":1,"isDeleted":"yes"}`, `{"id":"a","type":"line","version":1,"updated":"now"}`, `{"ID":"a","type":"line","version":1}`, `{"id":"a","type":"line","version":1e300}`} {
		if e, err := parseElement(json.RawMessage(raw)); err == nil {
			t.Errorf("%s is taken: %+v", raw, e)
		}
	}
}
