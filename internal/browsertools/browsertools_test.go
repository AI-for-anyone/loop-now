package browsertools_test

import (
	"encoding/json"
	"errors"
	"slices"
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
	if len(seen) != 13 {
		t.Fatalf("%d tools, want 13", len(seen))
	}
}

func TestOnlyActingToolsAreAskedAbout(t *testing.T) {
	var acting []string
	for _, tool := range browsertools.List() {
		if tool.Acts {
			acting = append(acting, tool.Name)
		}
	}
	want := []string{"tabs_create", "navigate", "click", "type", "press_key", "tabs_close"}
	if !slices.Equal(acting, want) {
		t.Fatalf("acting tools %v, want %v", acting, want)
	}
}

func TestParseChecksEachToolsInput(t *testing.T) {
	ok := []struct{ tool, input string }{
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
	}
	for _, c := range bad {
		_, _, err := browsertools.Parse(c.tool, json.RawMessage(c.input))
		var ie *browsertools.InputError
		if !errors.As(err, &ie) {
			t.Errorf("%s %s: %v, want an input error", c.tool, c.input, err)
		}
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
