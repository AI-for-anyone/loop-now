package permissions

import (
	"strings"
	"testing"
	"unicode/utf8"

	"loop-now/internal/server/store"
)

// The Inbox question carries the detail as it is when short; a long one is cut at a line's end and says how many lines
// were left out, never in the middle of a character.
func TestQuestionTextClipsTheDetail(t *testing.T) {
	short := "/w/a.html\n-<b>old</b>\n+<b>new</b>"
	r := store.PermissionRequest{Kind: "file_change", Title: "Edit /w/a.html", Detail: &short}
	if q := questionText(r); !strings.Contains(q, "\n\n"+short+"\n\nApprove or Reject.") {
		t.Fatalf("%q", q)
	}
	long := "/w/a.html\n" + strings.Repeat("+héllo wörld, ünïcode\n", 200)
	r.Detail = &long
	q := questionText(r)
	body := q[strings.Index(q, "\n\n")+2 : strings.LastIndex(q, "\n\nApprove or Reject.")]
	if !utf8.ValidString(q) || len(body) > 2000 || !strings.HasPrefix(body, "/w/a.html\n+héllo wörld, ünïcode\n") ||
		!strings.HasSuffix(body, " more lines not shown") {
		t.Fatalf("%d bytes:\n%s", len(body), body)
	}
	for _, l := range strings.Split(body, "\n")[1:strings.Count(body, "\n")] {
		if l != "+héllo wörld, ünïcode" {
			t.Fatalf("a shown line was cut: %q", l)
		}
	}
}
