package drawings

import (
	"bytes"
	"encoding/json"
	"errors"
	"maps"
	"math"
	"math/rand/v2"
	"reflect"
	"strconv"
	"time"
)

// element is an element of a drawing: its JSON as the editor wrote it, on one line, and the few fields the server looks
// at (the DrawingElement schema). It is never changed in place.
type element struct {
	raw     json.RawMessage
	id      string
	version int64
	nonce   int64
	index   string // empty when it has none
	deleted bool
	updated float64 // milliseconds since 1970; 0 when it does not say
	picture string  // the fileId of the picture it shows
}

// fields are the top fields of a JSON object, by their exact names (encoding/json would also take "ID" for "id").
type fields map[string]json.RawMessage

func fieldsOf(raw json.RawMessage) (fields, error) {
	var f fields
	if err := json.Unmarshal(raw, &f); err != nil {
		return nil, err
	}
	if f == nil {
		return nil, errors.New("must be an object")
	}
	return f, nil
}

// text, number and boolean read a field; ok is false when it is missing or something else.
func (f fields) text(name string) (value string, ok bool) {
	raw := f[name]
	if len(raw) == 0 || raw[0] != '"' {
		return "", false
	}
	return value, json.Unmarshal(raw, &value) == nil
}

func (f fields) number(name string) (float64, bool) {
	raw := f[name]
	if len(raw) == 0 || (raw[0] != '-' && (raw[0] < '0' || raw[0] > '9')) {
		return 0, false
	}
	v, err := strconv.ParseFloat(string(raw), 64)
	return v, err == nil
}

// integer reads a whole number that JSON and JavaScript keep exactly.
func (f fields) integer(name string) (int64, bool) {
	v, ok := f.number(name)
	if !ok || v != math.Trunc(v) || math.Abs(v) > 1<<53-1 {
		return 0, false
	}
	return int64(v), true
}

func (f fields) boolean(name string) (value, ok bool) {
	raw := string(f[name])
	return raw == "true", raw == "true" || raw == "false"
}

// has reports whether a field is there with a value; null counts as missing.
func (f fields) has(name string) bool {
	raw, ok := f[name]
	return ok && string(raw) != "null"
}

// encode writes the object on one line.
func (f fields) encode() json.RawMessage {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(map[string]json.RawMessage(f)); err != nil {
		return nil // cannot happen: every value was read as JSON
	}
	return bytes.TrimSpace(buf.Bytes())
}

func (f fields) set(name string, value any) {
	raw, _ := json.Marshal(value)
	f[name] = raw
}

// oneLine removes the white space between the tokens of a JSON value.
func oneLine(raw json.RawMessage) json.RawMessage {
	var buf bytes.Buffer
	buf.Grow(len(raw))
	if json.Compact(&buf, raw) != nil {
		return raw
	}
	return buf.Bytes()
}

// parseElement reads an element of a change; what the server looks at has to be right.
func parseElement(raw json.RawMessage) (*element, error) {
	f, err := fieldsOf(raw)
	if err != nil {
		return nil, errors.New("must be an object")
	}
	id, _ := f.text("id")
	kind, _ := f.text("type")
	if id == "" || kind == "" {
		return nil, errors.New("must have an id and a type")
	}
	if v, ok := f.integer("version"); !ok || v < 0 {
		return nil, errors.New("must have a version, a whole number from 0")
	}
	if f.repairOptional() {
		return nil, errors.New("versionNonce, index, isDeleted or updated is of the wrong type")
	}
	return newElement(f, oneLine(raw)), nil
}

// repairOptional removes the optional fields the server looks at when they are of the wrong type, and reports whether
// there was one.
func (f fields) repairOptional() (repaired bool) {
	drop := func(name string, ok bool) {
		if _, there := f[name]; there && !ok {
			delete(f, name)
			repaired = true
		}
	}
	_, ok := f.integer("versionNonce")
	drop("versionNonce", ok)
	_, ok = f.text("index")
	drop("index", ok || !f.has("index"))
	_, ok = f.boolean("isDeleted")
	drop("isDeleted", ok)
	_, ok = f.number("updated")
	drop("updated", ok)
	return repaired
}

// newElement takes over fields that were checked, and their JSON.
func newElement(f fields, raw json.RawMessage) *element {
	e := &element{raw: raw}
	e.id, _ = f.text("id")
	e.version, _ = f.integer("version")
	e.nonce, _ = f.integer("versionNonce")
	e.index, _ = f.text("index")
	e.deleted, _ = f.boolean("isDeleted")
	e.updated, _ = f.number("updated")
	e.picture, _ = f.text("fileId")
	return e
}

// with returns the element with other values of some fields.
func (e *element) with(values map[string]any) *element {
	f, err := fieldsOf(e.raw)
	if err != nil {
		return e // cannot happen: it was read before
	}
	for name, value := range values {
		f.set(name, value)
	}
	return newElement(f, f.encode())
}

// madeAfter is a new state of the element that is made here, with other values of some fields, newer than a version. Like
// one made in the editor it has a versionNonce of its own: the editor's undo takes two states with the same one for one.
func (e *element) madeAfter(version int64, values map[string]any) *element {
	all := map[string]any{"version": version + 1, "versionNonce": rand.Int32()}
	maps.Copy(all, values)
	return e.with(all)
}

// newer reports whether next wins over the state current of the same element (nil: there is none). It is the editor's own
// rule, so everyone who merges ends with the same drawing.
func newer(next, current *element) bool {
	return current == nil || next.version > current.version || (next.version == current.version && next.nonce < current.nonce)
}

// same reports whether two states of an element say the same, however they are written.
func same(a, b *element) bool { return sameJSON(a.raw, b.raw) }

// sameContent is same, apart from which state is the newer one.
func sameContent(a, b *element) bool {
	if bytes.Equal(a.raw, b.raw) {
		return true
	}
	if a.deleted != b.deleted {
		return false
	}
	var x, y map[string]any
	if json.Unmarshal(a.raw, &x) != nil || json.Unmarshal(b.raw, &y) != nil {
		return false
	}
	for _, m := range []map[string]any{x, y} {
		delete(m, "version")
		delete(m, "versionNonce")
		delete(m, "updated")
		delete(m, "isDeleted") // compared above; missing means false
	}
	return reflect.DeepEqual(x, y)
}

func sameJSON(a, b json.RawMessage) bool {
	if bytes.Equal(a, b) {
		return true
	}
	var x, y any
	return json.Unmarshal(a, &x) == nil && json.Unmarshal(b, &y) == nil && reflect.DeepEqual(x, y)
}

func millis(t time.Time) int64 { return t.UnixMilli() }
