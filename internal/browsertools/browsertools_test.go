package browsertools_test

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/santhosh-tekuri/jsonschema/v6"

	"loop-now/internal/browsertools"
)

func TestEveryToolHasAValidObjectSchema(t *testing.T) {
	seen := map[string]bool{}
	for _, tool := range browsertools.List() {
		if seen[tool.Name] {
			t.Fatalf("tool %s listed twice", tool.Name)
		}
		seen[tool.Name] = true
		if tool.Description == "" {
			t.Errorf("%s has no description", tool.Name)
		}
		var doc any
		if err := json.Unmarshal(tool.InputSchema, &doc); err != nil {
			t.Fatalf("%s schema: %v", tool.Name, err)
		}
		c := jsonschema.NewCompiler()
		if err := c.AddResource("mem://"+tool.Name, doc); err != nil {
			t.Fatal(err)
		}
		if _, err := c.Compile("mem://" + tool.Name); err != nil {
			t.Fatalf("%s schema does not compile: %v", tool.Name, err)
		}
		var top struct {
			Type     string         `json:"type"`
			Props    map[string]any `json:"properties"`
			Required []string       `json:"required"`
		}
		_ = json.Unmarshal(tool.InputSchema, &top)
		if top.Type != "object" {
			t.Errorf("%s schema type %q", tool.Name, top.Type)
		}
		if tool.NeedsTab != slices.Contains(top.Required, "tabId") {
			t.Errorf("%s: NeedsTab %v but schema requires %v", tool.Name, tool.NeedsTab, top.Required)
		}
	}
	if len(seen) != 14 {
		t.Fatalf("%d tools, want 14", len(seen))
	}
}

func TestOnlyActingToolsAreAskedAbout(t *testing.T) {
	var acting []string
	for _, tool := range browsertools.List() {
		if tool.Acts {
			acting = append(acting, tool.Name)
		}
	}
	want := []string{"tabs_create", "navigate", "click", "type", "press_key", "upload_file", "tabs_close"}
	if !slices.Equal(acting, want) {
		t.Fatalf("acting tools %v, want %v", acting, want)
	}
}

// upload is upload_file's input with these paths (as JSON strings, so they are absolute on every system).
func upload(ref string, paths ...string) string {
	b, _ := json.Marshal(map[string]any{"tabId": 3, "ref": ref, "paths": paths})
	return string(b)
}

func TestParseChecksEachToolsInput(t *testing.T) {
	abs := filepath.Join(os.TempDir(), "clip.mp4")
	ok := []struct{ tool, input string }{
		{"upload_file", upload("e7", abs)},
		{"upload_file", upload("e7", abs, filepath.Join(os.TempDir(), "cover.jpg"))},
		{"upload_file", `{"tabId":3,"x":10,"y":20,"paths":` + string(must(json.Marshal([]string{abs}))) + `}`},
		{"tabs_list", ``},
		{"tabs_list", `{}`},
		{"tabs_create", `{"url":"https://example.com/a"}`},
		{"navigate", `{"tabId":3,"url":"back"}`},
		{"navigate", `{"tabId":3,"url":"http://127.0.0.1:5198/x"}`},
		{"read_page", `{"tabId":3,"filter":"interactive"}`},
		{"find", `{"tabId":3,"text":"Publish"}`},
		{"click", `{"tabId":3,"ref":"e4"}`},
		{"click", `{"tabId":3,"x":10,"y":20.5,"button":"right","double":true}`},
		{"type", `{"tabId":3,"text":"hi","ref":"e2","clear":true}`},
		{"press_key", `{"tabId":3,"key":"Meta+Enter"}`},
		{"scroll", `{"tabId":3,"direction":"down","amount":300}`},
		{"scroll", `{"tabId":3,"ref":"e9"}`},
		{"tabs_close", `{"tabId":0}`},
		{"wait", `{"seconds":2}`},
		{"wait", `{"tabId":1,"text":"Done"}`},
	}
	for _, c := range ok {
		if _, _, err := browsertools.Parse(c.tool, json.RawMessage(c.input)); err != nil {
			t.Errorf("%s %s: %v", c.tool, c.input, err)
		}
	}
	bad := []struct{ tool, input string }{
		{"nope", `{}`},
		{"tabs_create", `{"url":"file:///etc/passwd"}`},
		{"tabs_create", `{"url":"javascript:alert(1)"}`},
		{"tabs_create", `{"url":"chrome://settings"}`},
		{"navigate", `{"url":"https://example.com"}`},
		{"read_page", `{"tabId":1,"filter":"some"}`},
		{"click", `{"tabId":1}`},
		{"click", `{"tabId":1,"ref":"e1","x":1,"y":2}`},
		{"click", `{"tabId":1,"x":1}`},
		{"click", `{"tabId":-1,"ref":"e1"}`},
		{"type", `{"tabId":1}`},
		{"press_key", `{"tabId":1,"key":" "}`},
		{"scroll", `{"tabId":1}`},
		{"scroll", `{"tabId":1,"direction":"sideways"}`},
		{"wait", `{"seconds":31}`},
		{"wait", `{"text":"x"}`},
		{"wait", `{}`},
		{"tabs_close", `{"tabId":1,"extra":true}`},
		{"upload_file", upload("e7")},
		{"upload_file", upload("", abs)},
		{"upload_file", upload("e7", "clip.mp4")},
		{"upload_file", upload("e7", "~/clip.mp4")},
		{"upload_file", upload("e7", abs, "")},
		{"upload_file", `{"tabId":3,"ref":"e7","x":1,"y":2,"paths":` + string(must(json.Marshal([]string{abs}))) + `}`},
		{"upload_file", `{"ref":"e7","paths":` + string(must(json.Marshal([]string{abs}))) + `}`},
	}
	for _, c := range bad {
		_, _, err := browsertools.Parse(c.tool, json.RawMessage(c.input))
		var ie *browsertools.InputError
		if !errors.As(err, &ie) {
			t.Errorf("%s %s: %v, want an input error", c.tool, c.input, err)
		}
	}
}

func must(b []byte, err error) []byte {
	if err != nil {
		panic(err)
	}
	return b
}

func TestUploadFileSaysItIsTheWayToUpload(t *testing.T) {
	tool, ok := browsertools.Lookup("upload_file")
	if !ok || !tool.Acts || !tool.NeedsTab {
		t.Fatalf("upload_file: %+v %v", tool, ok)
	}
	if !strings.Contains(tool.Description, "never click an upload button to pick files") {
		t.Fatalf("upload_file's description: %s", tool.Description)
	}
	_, in, err := browsertools.Parse("upload_file", json.RawMessage(upload("e7", filepath.Join(os.TempDir(), "a.png"), filepath.Join(os.TempDir(), "b.png"))))
	if err != nil || len(in.Paths) != 2 || in.Ref != "e7" {
		t.Fatalf("parsed %+v %v", in, err)
	}
	// Clicking and screenshots: an upload button never opens a window; a screenshot leaves the person's tab in front.
	click, _ := browsertools.Lookup("click")
	if !strings.Contains(click.Description, "upload_file") {
		t.Fatalf("click's description does not point at upload_file: %s", click.Description)
	}
	shot, _ := browsertools.Lookup("screenshot")
	if strings.Contains(shot.Description, "becomes the shown tab") || !strings.Contains(shot.Description, "without bringing it to the front") {
		t.Fatalf("screenshot's description: %s", shot.Description)
	}
}

func TestSiteIsTheHostWithAPortThatIsNotTheDefault(t *testing.T) {
	cases := map[string]string{
		"https://Creator.Xiaohongshu.com/publish?x=1": "creator.xiaohongshu.com",
		"http://127.0.0.1:5198/":                      "127.0.0.1:5198",
		"http://example.com:80/a":                     "example.com",
		"https://example.com:443":                     "example.com",
		"https://example.com:8443/":                   "example.com:8443",
		"http://[::1]:3000/":                          "[::1]:3000",
		"file:///tmp/x":                               "",
		"about:blank":                                 "",
	}
	for in, want := range cases {
		if got := browsertools.Site(in); got != want {
			t.Errorf("Site(%q) = %q, want %q", in, got, want)
		}
	}
}
