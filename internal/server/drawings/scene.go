package drawings

import (
	"bytes"
	"cmp"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/url"
	"slices"
	"strings"
	"time"
)

// Why a file is not opened: it is not a drawing, or it is above the limits.
var (
	errUnreadable = errors.New("not a drawing")
	errTooLarge   = errors.New("larger than a drawing may be")
)

const (
	// keepDeleted is how long a deleted element stays in the file, so that a window that still has it does not bring it
	// back, and how long a picture stays that no element shows.
	keepDeleted = 24 * time.Hour
	// pictureOnItsWay is how long a picture that no element shows yet is not dropped to make room: it is sent before the
	// element.
	pictureOnItsWay = 10 * time.Minute
)

// scene is the content of a drawing. It is never changed once it is in memory: a change makes a clone.
type scene struct {
	elements map[string]*element // the deleted ones of the last 24 hours too
	appState AppState
	pictures map[string]*picture
}

func newScene() *scene {
	return &scene{elements: map[string]*element{}, appState: AppState{}, pictures: map[string]*picture{}}
}

func (sc *scene) clone() *scene {
	return &scene{elements: maps.Clone(sc.elements), appState: maps.Clone(sc.appState), pictures: maps.Clone(sc.pictures)}
}

// visible returns the scene without what was deleted, and without the pictures nothing shows.
func (sc *scene) visible() *scene {
	out, shown := sc.clone(), sc.shown()
	for id, e := range out.elements {
		if e.deleted {
			delete(out.elements, id)
		}
	}
	for id := range out.pictures {
		if !shown[id] {
			delete(out.pictures, id)
		}
	}
	return out
}

// live counts the elements that are not deleted.
func (sc *scene) live() int {
	n := 0
	for _, e := range sc.elements {
		if !e.deleted {
			n++
		}
	}
	return n
}

// byPlace orders elements from back to front.
func byPlace(a, b *element) int {
	return cmp.Or(cmp.Compare(a.index, b.index), cmp.Compare(a.id, b.id))
}

// sorted returns the elements from back to front, the deleted ones or the others.
func (sc *scene) sorted(deleted bool) []*element {
	out := make([]*element, 0, len(sc.elements))
	for _, e := range sc.elements {
		if e.deleted == deleted {
			out = append(out, e)
		}
	}
	slices.SortFunc(out, byPlace)
	return out
}

func raws(list []*element) []json.RawMessage {
	out := make([]json.RawMessage, len(list))
	for i, e := range list {
		out[i] = e.raw
	}
	return out
}

func ids(list []*element) []string {
	out := make([]string, len(list))
	for i, e := range list {
		out[i] = e.id
	}
	return out
}

// top is the place of the element in front of all others, empty without elements.
func (sc *scene) top() string {
	top := ""
	for _, e := range sc.elements {
		if !e.deleted {
			top = max(top, e.index)
		}
	}
	return top
}

// parseScene reads an .excalidraw file. What cannot be used in it is left out. An element without an id, a version or a
// place gets one, the same way each time: programs that write such files by hand leave them out.
func parseScene(data []byte, now time.Time) (*scene, error) {
	file, err := fieldsOf(bytes.TrimPrefix(data, []byte("\ufeff")))
	if err != nil {
		return nil, errUnreadable
	}
	var elements, deleted []json.RawMessage
	if raw := file["elements"]; len(raw) == 0 || raw[0] != '[' || json.Unmarshal(raw, &elements) != nil {
		return nil, errUnreadable
	}
	sc := newScene()
	order := make([]*element, 0, len(elements)) // as they are in the file, without the deleted ones
	for i, raw := range elements {
		e := sc.repair(raw, i+1)
		if e == nil {
			continue
		}
		sc.elements[e.id] = e
		if !e.deleted {
			order = append(order, e)
		}
	}
	if len(order) > MaxElements {
		return nil, errTooLarge
	}
	sc.place(order)
	// Where deleted elements are kept (see encode); Excalidraw itself does not read them.
	if json.Unmarshal(file["deletedElements"], &deleted) == nil {
		for _, raw := range deleted {
			if e, err := parseElement(raw); err == nil && e.deleted && sc.elements[e.id] == nil {
				sc.elements[e.id] = e
			}
		}
	}
	if settings, err := fieldsOf(file["appState"]); err == nil {
		for name, value := range settings {
			if check := settingChecks[name]; check != nil && check(settings) {
				sc.appState[name] = oneLine(value)
			}
		}
	}
	if pictures, err := fieldsOf(file["files"]); err == nil {
		for id, raw := range pictures {
			if p := parsePicture(id, raw, now); p != nil {
				sc.pictures[id] = p
			}
		}
	}
	return sc, nil
}

// repair reads the element at a position of a file, filling in an id and a version when they are missing; nil when it is
// no element.
func (sc *scene) repair(raw json.RawMessage, position int) *element {
	f, err := fieldsOf(raw)
	if err != nil {
		return nil
	}
	if kind, _ := f.text("type"); kind == "" {
		return nil
	}
	repaired := f.repairOptional()
	id, _ := f.text("id")
	if id == "" || sc.elements[id] != nil {
		base := cmp.Or(id, "element")
		for id = fmt.Sprintf("%s-%d", base, position); sc.elements[id] != nil; id += "-" {
		}
		f.set("id", id)
		repaired = true
	}
	if v, ok := f.integer("version"); !ok || v < 0 {
		f.set("version", 1)
		repaired = true
	}
	if repaired {
		return newElement(f, f.encode())
	}
	return newElement(f, oneLine(raw))
}

// place gives the elements without a place one, between those around them in the file.
func (sc *scene) place(order []*element) {
	after := ""
	for i := 0; i < len(order); i++ {
		if order[i].index != "" {
			after = order[i].index
			continue
		}
		end := i
		for end < len(order) && order[end].index == "" {
			end++
		}
		before := ""
		if end < len(order) {
			before = order[end].index
		}
		for k, index := range placesBetween(after, before, end-i) {
			e := order[i+k].with(map[string]any{"index": index})
			sc.elements[e.id] = e
			after = index
		}
		i = end - 1
	}
}

// encode writes the drawing as an .excalidraw file, an element, a setting's object and a picture to a line. The deleted
// elements are beside the others, where Excalidraw and people do not take them for elements.
func (sc *scene) encode() []byte {
	settings, _ := json.Marshal(sc.appState)
	live, deleted := sc.sorted(false), sc.sorted(true)
	size := 256 + len(settings)
	for _, e := range sc.elements {
		size += len(e.raw) + 6
	}
	for id, p := range sc.pictures {
		size += len(id) + len(p.raw) + 16
	}
	var b bytes.Buffer
	b.Grow(size)
	list := func(name string, elements []*element) {
		b.WriteString("  \"" + name + "\": [")
		for i, e := range elements {
			if i > 0 {
				b.WriteByte(',')
			}
			b.WriteString("\n    ")
			b.Write(e.raw)
		}
		if len(elements) > 0 {
			b.WriteString("\n  ")
		}
		b.WriteByte(']')
	}
	b.WriteString("{\n  \"type\": \"excalidraw\",\n  \"version\": 2,\n  \"source\": \"loop-now\",\n")
	list("elements", live)
	b.WriteString(",\n  \"appState\": ")
	b.Write(settings)
	b.WriteString(",\n  \"files\": {")
	for i, id := range slices.Sorted(maps.Keys(sc.pictures)) {
		if i > 0 {
			b.WriteByte(',')
		}
		name, _ := json.Marshal(id)
		b.WriteString("\n    ")
		b.Write(name)
		b.WriteString(": ")
		b.Write(sc.pictures[id].raw)
	}
	if len(sc.pictures) > 0 {
		b.WriteString("\n  ")
	}
	b.WriteByte('}')
	if len(deleted) > 0 {
		b.WriteString(",\n")
		list("deletedElements", deleted)
	}
	b.WriteString("\n}\n")
	return b.Bytes()
}

// shown returns the ids of the pictures that elements show, and whether an element that is not deleted does.
func (sc *scene) shown() map[string]bool {
	out := map[string]bool{}
	for _, e := range sc.elements {
		if e.picture != "" {
			out[e.picture] = out[e.picture] || !e.deleted
		}
	}
	return out
}

// sweep drops the elements deleted more than 24 hours ago, whose ids it returns, and the pictures no element has shown
// since then.
func (sc *scene) sweep(now time.Time) []string {
	before := now.Add(-keepDeleted)
	var purged []string
	for id, e := range sc.elements {
		if e.deleted && e.updated < float64(millis(before)) {
			delete(sc.elements, id)
			purged = append(purged, id)
		}
	}
	shown := sc.shown()
	for id, p := range sc.pictures {
		if _, ok := shown[id]; !ok && p.created < millis(before) {
			delete(sc.pictures, id)
		}
	}
	return purged
}

// fit returns the file of the drawing. When it would be larger than maxBytes it first drops what was deleted, the oldest
// first, with the pictures only that showed, and pictures no element shows; errTooLarge when that is not enough.
func (sc *scene) fit(maxBytes int64, now time.Time) ([]byte, error) {
	data := sc.encode()
	over := int64(len(data)) - maxBytes
	if over <= 0 {
		return data, nil
	}
	dropPictures := func() {
		shown := sc.shown()
		for id, p := range sc.pictures {
			if _, ok := shown[id]; !ok && over > 0 && p.created < millis(now.Add(-pictureOnItsWay)) {
				delete(sc.pictures, id)
				over -= int64(len(p.raw))
			}
		}
	}
	dropPictures()
	deleted := sc.sorted(true)
	slices.SortStableFunc(deleted, func(a, b *element) int { return cmp.Compare(a.updated, b.updated) })
	for _, e := range deleted {
		if over <= 0 {
			break
		}
		delete(sc.elements, e.id)
		over -= int64(len(e.raw))
		if p := sc.pictures[e.picture]; p != nil {
			if _, ok := sc.shown()[e.picture]; !ok {
				delete(sc.pictures, e.picture)
				over -= int64(len(p.raw))
			}
		}
	}
	if data = sc.encode(); int64(len(data)) > maxBytes {
		return nil, errTooLarge
	}
	return data, nil
}

// settingChecks are the settings kept with a drawing (the DrawingAppState schema), each with what it has to be.
var settingChecks = map[string]func(fields) bool{
	"viewBackgroundColor": func(f fields) bool { _, ok := f.text("viewBackgroundColor"); return ok },
	"gridSize":            func(f fields) bool { _, ok := f.number("gridSize"); return ok || !f.has("gridSize") },
	"gridStep":            func(f fields) bool { _, ok := f.number("gridStep"); return ok },
	"gridModeEnabled":     func(f fields) bool { _, ok := f.boolean("gridModeEnabled"); return ok },
	"lockedMultiSelections": func(f fields) bool {
		var locked map[string]bool
		return f.has("lockedMultiSelections") && json.Unmarshal(f["lockedMultiSelections"], &locked) == nil
	},
}

// settingDefaults are what the editor takes for a setting that is missing.
var settingDefaults = AppState{
	"viewBackgroundColor":   json.RawMessage(`"#ffffff"`),
	"gridSize":              json.RawMessage(`20`),
	"gridStep":              json.RawMessage(`5`),
	"gridModeEnabled":       json.RawMessage(`false`),
	"lockedMultiSelections": json.RawMessage(`{}`),
}

// picture is a picture of a drawing, as it is in the file: {mimeType, id, dataURL, created}.
type picture struct {
	raw     json.RawMessage
	created int64  // milliseconds since 1970
	key     string // names its bytes and type
}

// parsePicture reads a picture of a file; nil when it is none the editor takes.
func parsePicture(id string, raw json.RawMessage, now time.Time) *picture {
	f, err := fieldsOf(raw)
	if err != nil || id == "" {
		return nil
	}
	mime, _ := f.text("mimeType")
	data, _ := f.text("dataURL")
	if !slices.Contains(FileTypes, mime) || !strings.HasPrefix(data, "data:") {
		return nil
	}
	sum := sha256.New()
	sum.Write([]byte(mime + "\n"))
	sum.Write([]byte(data))
	p := &picture{key: hex.EncodeToString(sum.Sum(nil)[:16])}
	if created, ok := f.number("created"); ok {
		p.created, p.raw = int64(created), oneLine(raw)
		return p
	}
	p.created = millis(now)
	f.set("created", p.created)
	p.raw = f.encode()
	return p
}

// newPicture makes the picture someone sends.
func newPicture(file File, now time.Time) *picture {
	f := fields{}
	f.set("mimeType", file.MimeType)
	f.set("id", file.ID)
	f.set("dataURL", "data:"+file.MimeType+";base64,"+base64.StdEncoding.EncodeToString(file.Data))
	f.set("created", millis(now))
	return parsePicture(file.ID, f.encode(), now)
}

// decode returns the picture's type and bytes.
func (p *picture) decode() (mime string, data []byte, err error) {
	f, err := fieldsOf(p.raw)
	if err != nil {
		return "", nil, err
	}
	mime, _ = f.text("mimeType")
	dataURL, _ := f.text("dataURL")
	head, body, ok := strings.Cut(dataURL, ",")
	if !ok {
		return "", nil, errors.New("the picture has no data")
	}
	if strings.HasSuffix(strings.ToLower(head), ";base64") {
		data, err = base64.StdEncoding.DecodeString(body)
		return mime, data, err
	}
	text, err := url.PathUnescape(body)
	return mime, []byte(text), err
}
