package pirpc

import (
	"testing"
	"time"
)

// Only Loop Now's permission gate makes ctx.ui calls that the platform answers (permissions_test.go); plugins have no
// Agent side since 2026-11-28. Any other dialog request is answered as cancelled right away (the default an extension
// gets when the request's timeout expires), so a turn never waits on it; notify, setStatus and the other
// fire-and-forget methods are ignored and recorded nowhere.
func TestExtensionUIDialogsAnsweredWithDefault(t *testing.T) {
	f := newPipeFake(t)
	o := &obsRec{}
	f.c.SetObserver(o)
	f.send(
		`{"type":"extension_ui_request","id":"d1","method":"confirm","title":"Clear the session?","message":"It will be lost"}`,
		`{"type":"extension_ui_request","id":"d2","method":"select","title":"Pick one","options":["a","b"],"timeout":10000}`,
		`{"type":"extension_ui_request","id":"d3","method":"input","title":"Name"}`,
		`{"type":"extension_ui_request","id":"d4","method":"editor","title":"Text"}`,
		`{"type":"extension_ui_request","id":"n1","method":"notify","message":"Blocked","notifyType":"warning"}`,
		`{"type":"extension_ui_request","id":"s1","method":"setStatus","statusKey":"ext","statusText":"Turn 3"}`,
		`{"type":"extension_ui_request","id":"w1","method":"setWidget","widgetKey":"ext","widgetLines":["x"]}`,
	)
	got := map[string]bool{}
	for range 4 {
		m := f.next()
		if m["type"] != "extension_ui_response" || m["cancelled"] != true {
			t.Fatalf("responses: %v", m)
		}
		got[m["id"].(string)] = true
	}
	if !got["d1"] || !got["d2"] || !got["d3"] || !got["d4"] {
		t.Fatalf("every dialog should get a response: %v", got)
	}
	time.Sleep(50 * time.Millisecond)
	if _, _, notices, _ := o.snapshot(); len(notices) != 0 {
		t.Fatalf("nothing is recorded: %+v", notices)
	}
}
