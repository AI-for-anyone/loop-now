package drawings

import (
	"encoding/json"
	"slices"
	"time"
)

// unseenFor is how long another program may take between reading a drawing's file and writing it: what was changed here
// within that time, and is not in what it writes, it has not seen. Later, a file without it means it.
const unseenFor = 30 * time.Second

// recent is what changed in a drawing here in the last unseenFor.
type recent struct {
	elements map[string]*recentElement
	settings map[string][]pastSetting
}

type recentElement struct {
	added time.Time // when it was drawn, or came back; zero when it was there before
	past  []pastElement
}

// pastElement is a former state of an element, pastSetting a former value of a setting (nil: none), until when it was
// that.
type pastElement struct {
	state *element
	until time.Time
}

type pastSetting struct {
	value json.RawMessage
	until time.Time
}

// note remembers a change of the scene before: the new states of elements, and all settings when some changed.
func (r *recent) note(before *scene, changed []*element, settings AppState, at time.Time) {
	if r.elements == nil {
		r.elements, r.settings = map[string]*recentElement{}, map[string][]pastSetting{}
	}
	since := at.Add(-unseenFor)
	for id, e := range r.elements {
		e.past = slices.DeleteFunc(e.past, func(p pastElement) bool { return p.until.Before(since) })
		if len(e.past) == 0 && e.added.Before(since) {
			delete(r.elements, id)
		}
	}
	for name, past := range r.settings {
		r.settings[name] = slices.DeleteFunc(past, func(p pastSetting) bool { return p.until.Before(since) })
	}
	for _, e := range changed {
		entry := r.elements[e.id]
		if entry == nil {
			entry = &recentElement{}
			r.elements[e.id] = entry
		}
		old := before.elements[e.id]
		if old == nil || (old.deleted && !e.deleted) {
			entry.added = at
		}
		if old != nil {
			entry.past = append(entry.past, pastElement{old, at})
		}
	}
	for name, value := range settings {
		if old := before.appState[name]; !sameJSON(old, value) {
			r.settings[name] = append(r.settings[name], pastSetting{old, at})
		}
	}
}

// added reports whether an element came after since.
func (r *recent) added(id string, since time.Time) bool {
	e := r.elements[id]
	return e != nil && e.added.After(since)
}

// was reports whether the state of an element is one it had here until after since.
func (r *recent) was(state *element, since time.Time) bool {
	e := r.elements[state.id]
	return e != nil && slices.ContainsFunc(e.past, func(p pastElement) bool { return p.until.After(since) && sameContent(p.state, state) })
}

func (r *recent) hadSetting(name string, value json.RawMessage, since time.Time) bool {
	return slices.ContainsFunc(r.settings[name], func(p pastSetting) bool { return p.until.After(since) && sameJSON(p.value, value) })
}

// merged is a drawing after its file was changed from outside.
type merged struct {
	scene    *scene
	changed  []*element // whose state is new
	settings bool       // settings changed
	rewrite  bool       // the file lacks something that is to stay
	ahead    bool       // the scene has newer versions than the file, or knows of deleted elements the file does not
}

// mergeOutside merges the file another program wrote with what the drawing was. The file wins, and its elements become
// newer than what the open windows have: the program may not have raised their versions. But what changed here while the
// program had an older state of the file (was) is not lost.
func mergeOutside(prior, file *scene, was *recent, now time.Time) merged {
	since := now.Add(-unseenFor)
	m := merged{scene: file.clone()}
	take := func(e *element, isChange bool) {
		m.scene.elements[e.id] = e
		if isChange {
			m.changed = append(m.changed, e)
		}
	}
	for id, f := range file.elements {
		p := prior.elements[id]
		switch {
		case p == nil:
			take(f, true)
		case same(p, f):
			take(p, false)
		case newer(f, p) && f.nonce != p.nonce:
			take(f, true)
		case newer(f, p): // the program only raised the version
			m.ahead = true
			take(f.madeAfter(f.version, nil), true)
		case sameContent(f, p):
			m.ahead = true
			take(p, false)
		case was.was(f, since):
			m.rewrite = true
			take(p, false)
		default:
			m.ahead = true
			take(f.madeAfter(p.version, nil), true)
		}
	}
	for id, p := range prior.elements {
		switch {
		case file.elements[id] != nil:
		case p.deleted:
			m.ahead = true
			take(p, false)
		case was.added(id, since):
			m.rewrite = true
			take(p, false)
		default:
			m.ahead = true
			take(p.madeAfter(p.version, map[string]any{"isDeleted": true, "updated": millis(now)}), true)
		}
	}
	slices.SortFunc(m.changed, byPlace)
	for name, p := range prior.appState {
		f, ok := file.appState[name]
		switch {
		case !ok:
			m.ahead = true
			m.scene.appState[name] = p
		case sameJSON(p, f):
			m.scene.appState[name] = p
		case was.hadSetting(name, f, since):
			m.rewrite = true
			m.scene.appState[name] = p
		default:
			m.settings = true
		}
	}
	for name := range file.appState {
		if _, ok := prior.appState[name]; !ok {
			m.settings = true
		}
	}
	shown := m.scene.shown()
	for id, p := range prior.pictures {
		if file.pictures[id] != nil {
			continue
		}
		used, known := shown[id]
		if !known && p.created < millis(now.Add(-keepDeleted)) {
			continue
		}
		m.scene.pictures[id] = p
		if used || !known {
			m.rewrite = true
		} else {
			m.ahead = true
		}
	}
	return m
}
