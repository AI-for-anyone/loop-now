package drawings

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"
)

// outside merges a file someone else wrote with what is in memory.
func outside(t *testing.T, prior *scene, file []byte, was *recent, now time.Time) merged {
	t.Helper()
	return mergeOutside(prior, mustParse(t, file), was, now)
}

// A file written by another program wins over what is in memory, and is newer than what the open windows have.
func TestAFileFromOutsideWins(t *testing.T) {
	now := time.Now()
	prior := mustParse(t, drawingFile(el("1", 5, `"x":1`), el("2", 5, ""), el("3", 5, "")))
	m := outside(t, prior, drawingFile(el("1", 5, `"x":2`), el("2", 5, ""), el("4", 1, "")), &recent{}, now)
	if got := ids(m.changed); !slices.Equal(got, []string{"1", "3", "4"}) {
		t.Fatalf("changed: %q", got)
	}
	if e := m.scene.elements["1"]; e.version != 6 || field(t, e, "x") != 2.0 || field(t, e, "version") != 6.0 {
		t.Errorf("a change without a higher version gets one: %s", e.raw)
	}
	if e := m.scene.elements["3"]; !e.deleted || e.version != 6 || field(t, e, "isDeleted") != true || time.UnixMilli(int64(e.updated)).Before(now.Add(-time.Minute)) {
		t.Errorf("an element that is gone from the file is deleted: %s", e.raw)
	}
	if m.rewrite {
		t.Error("the file has it all, it need not be written")
	}
	if !m.ahead {
		t.Error("the versions are newer than those in the file")
	}
	if prior.elements["1"].version != 5 || prior.elements["3"].deleted {
		t.Error("what was in memory is changed in place")
	}
}

// The editor's undo takes two states of an element with the same versionNonce for one state. So a state made here has a new
// one, and so has one whose program only raised the version. Read again, the same file is no change.
func TestAChangeFromOutsideCanBeUndone(t *testing.T) {
	now := time.Now()
	prior := mustParse(t, drawingFile(el("1", 5, `"x":1`), el("2", 5, `"x":1`), el("3", 5, `"x":1`), el("4", 5, "")))
	onlyVersion := strings.Replace(el("2", 5, `"x":2`), `"version":5`, `"version":7`, 1)
	file := drawingFile(el("1", 5, `"x":2`), onlyVersion, el("3", 6, `"x":2`))
	m := outside(t, prior, file, &recent{}, now)
	if got := ids(m.changed); !slices.Equal(got, []string{"1", "2", "3", "4"}) || !m.ahead || m.rewrite {
		t.Fatalf("changed: %q, ahead %v, rewrite %v", got, m.ahead, m.rewrite)
	}
	for id, version := range map[string]int64{"1": 6, "2": 8, "3": 6, "4": 6} {
		if e := m.scene.elements[id]; e.version != version || e.nonce == prior.elements[id].nonce {
			t.Errorf("%s: want version %d and another versionNonce than %d: %s", id, version, prior.elements[id].nonce, e.raw)
		}
	}
	if e := m.scene.elements["3"]; string(e.raw) != el("3", 6, `"x":2`) {
		t.Errorf("one with a new state of its own stays as it is written: %s", e.raw)
	}
	if again := outside(t, m.scene, file, &recent{}, now); len(again.changed) != 0 || again.rewrite {
		t.Errorf("the same file read again: changed %q, rewrite %v", ids(again.changed), again.rewrite)
	}
}

// The same content written differently, or with older versions, is no change.
func TestAFileWrittenAgainIsNoChange(t *testing.T) {
	prior := mustParse(t, drawingFile(el("1", 5, `"x":1.0,"text":"你"`), el("2", 5, ""))) // check-english: zh (escaped and unescaped text are the same)
	for name, file := range map[string][]byte{
		"other spelling": drawingFile(`{"text":"\u4f60","x":1,"updated":1,"isDeleted":false,"index":"a1","versionNonce":50,"version":5,"type":"rectangle","id":"1"}`, el("2", 5, "")),
		"older versions": drawingFile(el("1", 2, `"x":1.0,"text":"你"`), el("2", 3, "")), // check-english: zh
	} {
		m := outside(t, prior, file, &recent{}, time.Now())
		if len(m.changed) != 0 || m.settings || m.rewrite || m.scene.elements["1"].version != 5 {
			t.Errorf("%s: changed %q", name, ids(m.changed))
		}
	}
}

// Another program reads the file, thinks and writes it. What changed here in between is not in what it writes, and is not
// lost: what is new here stays, and an element it did not touch keeps its newer state.
func TestChangesTheOtherProgramDidNotSee(t *testing.T) {
	now := time.Now()
	read := drawingFile(el("1", 5, `"x":1`), el("2", 5, `"x":1`), el("3", 5, ""))
	was := &recent{}
	before := mustParse(t, read)
	prior := before.clone()
	change := func(raw string) {
		e := mustElement(t, raw)
		was.note(before, []*element{e}, nil, now.Add(-time.Second))
		prior.elements[e.id] = e
	}
	change(el("1", 6, `"x":7`)) // moved here
	change(el("9", 1, ""))      // drawn here
	change(gone("3", 6, now))   // deleted here
	m := outside(t, prior, drawingFile(el("1", 5, `"x":1`), el("2", 5, `"x":3`), el("3", 5, ""), el("8", 1, "")), was, now)
	if x := field(t, m.scene.elements["1"], "x"); x != 7.0 {
		t.Errorf("the element moved here is moved back: x %v", x)
	}
	if x := field(t, m.scene.elements["2"], "x"); x != 3.0 {
		t.Errorf("the element moved there: x %v", x)
	}
	if m.scene.elements["9"] == nil || m.scene.elements["9"].deleted || m.scene.elements["8"] == nil {
		t.Error("an element drawn at the same time is lost")
	}
	if !m.scene.elements["3"].deleted {
		t.Error("the element deleted here is back")
	}
	if got := ids(m.changed); !slices.Equal(got, []string{"2", "8"}) || !m.rewrite {
		t.Errorf("changed %q, rewrite %v: the file lacks what was drawn here", got, m.rewrite)
	}

	// Later the same file is meant as it is: someone went back to it.
	m = outside(t, prior, read, was, now.Add(unseenFor+time.Second))
	if x := field(t, m.scene.elements["1"], "x"); x != 1.0 || !m.scene.elements["9"].deleted || m.scene.elements["3"].deleted || m.rewrite {
		t.Errorf("an old state of the file is brought back: %s", m.scene.encode())
	}
	if m.scene.elements["1"].version != 7 || m.scene.elements["3"].version != 7 {
		t.Error("and is newer than what the windows have")
	}
}

// Settings and pictures follow the same rule.
func TestSettingsAndPicturesFromOutside(t *testing.T) {
	now := time.Now()
	file := func(color string, elements string, files string) []byte {
		return []byte(fmt.Sprintf(`{"elements":[%s],"appState":{"viewBackgroundColor":%q},"files":{%s}}`, elements, color, files))
	}
	png := func(id string) string {
		return fmt.Sprintf(`%q:{"mimeType":"image/png","dataURL":"data:image/png;base64,AAAA","created":%d}`, id, now.UnixMilli())
	}
	before := mustParse(t, file("#fff", el("1", 1, `"fileId":"a"`), png("a")))
	was := &recent{}
	was.note(before, nil, AppState{"viewBackgroundColor": json.RawMessage(`"#000"`)}, now.Add(-time.Second))
	prior := before.clone()
	prior.appState = AppState{"viewBackgroundColor": json.RawMessage(`"#000"`), "gridStep": json.RawMessage(`5`)}
	prior.pictures["sent"] = mustPicture(t, "sent", strings.SplitN(png("sent"), ":", 2)[1])

	m := outside(t, prior, file("#fff", el("1", 1, `"fileId":"a"`), ""), was, now)
	if string(m.scene.appState["viewBackgroundColor"]) != `"#000"` || m.settings || !m.rewrite {
		t.Errorf("the color chosen here a second ago stays: %s", m.scene.appState["viewBackgroundColor"])
	}
	if m.scene.pictures["a"] == nil || m.scene.pictures["sent"] == nil {
		t.Error("a picture that is shown, or was just sent, is lost")
	}
	m = outside(t, prior, file("#eee", el("1", 1, `"fileId":"a"`), png("a")+","+png("sent")), was, now)
	if string(m.scene.appState["viewBackgroundColor"]) != `"#eee"` || !m.settings || m.rewrite || string(m.scene.appState["gridStep"]) != "5" {
		t.Errorf("another color from outside: %v, rewrite %v", m.scene.appState, m.rewrite)
	}
}
