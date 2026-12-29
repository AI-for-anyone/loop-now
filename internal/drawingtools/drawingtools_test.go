package drawingtools_test

import (
	"encoding/json"
	"errors"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/santhosh-tekuri/jsonschema/v6"

	"loop-now/internal/drawingtools"
)

func TestTheToolsAndTheirSchemas(t *testing.T) {
	var names, changing []string
	for _, tool := range drawingtools.List() {
		names = append(names, tool.Name)
		if tool.Changes {
			changing = append(changing, tool.Name)
		}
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
		// Every tool but the two that need none says which drawing it is about.
		if own := tool.Name == "list_drawings" || tool.Name == "create_drawing"; own == slices.Contains(top.Required, "drawing") {
			t.Errorf("%s requires %v", tool.Name, top.Required)
		}
	}
	// None deletes a drawing: that is the person's.
	if want := []string{"list_drawings", "create_drawing", "get_drawing", "add_elements", "add_mermaid", "update_elements", "delete_elements", "get_image", "rename_drawing", "save_picture"}; !slices.Equal(names, want) {
		t.Fatalf("tools %v, want %v", names, want)
	}
	if want := []string{"create_drawing", "add_elements", "add_mermaid", "update_elements", "delete_elements", "rename_drawing", "save_picture"}; !slices.Equal(changing, want) {
		t.Fatalf("changing tools %v, want %v", changing, want)
	}
}

// Every Agent of a project pays for the names, descriptions and schemas on every turn, unless its CLI gives the model a
// tool's description only when it is wanted. With the prompt's section about drawings they are to stay about 2,500
// tokens. Measured with Claude Code and Haiku on 2026-12-29: 2,652 with this list of 4.8 KB, of them 260 for the section,
// and 447 as Claude Code sends them by itself.
func TestTheListStaysSmall(t *testing.T) {
	size := 0
	for _, tool := range drawingtools.List() {
		size += len(tool.Name) + len(tool.Description) + len(tool.InputSchema)
	}
	if size > 4800 {
		t.Fatalf("the list has %d bytes: shorten descriptions before adding any", size)
	}
}

// The model is told of every field an element can have and of the values it takes, most of them in one sentence.
func TestTheModelIsToldOfEveryField(t *testing.T) {
	add, _ := drawingtools.Lookup(drawingtools.AddElements)
	told := string(add.InputSchema)
	for _, word := range strings.Fields("type id x y width height angle text label start end startArrowhead endArrowhead elbowed points children name " +
		"strokeColor backgroundColor fillStyle strokeWidth strokeStyle roughness opacity rounded fontSize fontFamily textAlign link locked groupIds " +
		"rectangle ellipse diamond arrow line frame stickynote none triangle bar circle circle_outline cardinality_ one many " +
		"one_or_many zero_or_one zero_or_many solid hachure cross-hatch zigzag dashed dotted hand normal code left center right") {
		if !regexp.MustCompile(`(^|[^\w-])` + word + `($|[^\w-])`).MatchString(told) {
			t.Errorf("add_elements does not say %s", word)
		}
	}
}

// A CLI may check a call against the listed schema before it passes it on, and refuse a field the schema does not name
// where the schema does not say that there are more (agy 1.5.20). Most fields of an element are only in a sentence, so
// the schemas have to say it, or such an Agent can neither colour nor change anything.
func TestAClientThatRefusesUnlistedFieldsPassesEveryInputOn(t *testing.T) {
	var closed func(v any)
	closed = func(v any) {
		switch v := v.(type) {
		case map[string]any:
			for _, in := range v {
				closed(in)
			}
			if _, says := v["additionalProperties"]; v["type"] == "object" && !says {
				v["additionalProperties"] = false
			}
		case []any:
			for _, in := range v {
				closed(in)
			}
		}
	}
	schemas := map[string]*jsonschema.Schema{}
	for _, tool := range drawingtools.List() {
		var schema any
		if err := json.Unmarshal(tool.InputSchema, &schema); err != nil {
			t.Fatal(err)
		}
		closed(schema)
		c := jsonschema.NewCompiler()
		if err := c.AddResource(tool.Name, schema); err != nil {
			t.Fatal(err)
		}
		schemas[tool.Name] = c.MustCompile(tool.Name)
	}
	for _, c := range taken(t) {
		if c.input == "" || c.input == "null" {
			continue // a CLI sends an object
		}
		var input any
		if err := json.Unmarshal([]byte(c.input), &input); err != nil {
			t.Fatal(err)
		}
		if err := schemas[c.tool].Validate(input); err != nil {
			t.Errorf("%s %s: %v", c.tool, c.input, err)
		}
	}
}

// Some models' services refuse every request with a schema that has an object without a single property.
func TestEveryObjectInTheSchemasNamesAProperty(t *testing.T) {
	var look func(tool string, v any)
	look = func(tool string, v any) {
		switch v := v.(type) {
		case map[string]any:
			if props, _ := v["properties"].(map[string]any); v["type"] == "object" && len(props) == 0 {
				t.Errorf("%s: %v", tool, v)
			}
			for _, in := range v {
				look(tool, in)
			}
		case []any:
			for _, in := range v {
				look(tool, in)
			}
		}
	}
	for _, tool := range drawingtools.List() {
		var schema map[string]any
		if err := json.Unmarshal(tool.InputSchema, &schema); err != nil {
			t.Fatal(err)
		}
		for _, property := range schema["properties"].(map[string]any) { // list_drawings itself takes nothing
			look(tool.Name, property)
		}
	}
}

// A CLI that goes by a tool's hints asks about none of them.
func TestTheHintsAskForNoApproval(t *testing.T) {
	for i, tool := range drawingtools.MCPList() {
		b, err := json.Marshal(tool)
		if err != nil {
			t.Fatal(err)
		}
		var got struct {
			Name        string `json:"name"`
			Description string `json:"description"`
			InputSchema struct {
				Type string `json:"type"`
			} `json:"inputSchema"`
			Annotations map[string]bool `json:"annotations"`
		}
		if err := json.Unmarshal(b, &got); err != nil {
			t.Fatal(err)
		}
		listed := drawingtools.List()[i]
		if got.Name != listed.Name || got.Description != listed.Description || got.InputSchema.Type != "object" {
			t.Fatalf("listed as %s", b)
		}
		destructive, said := got.Annotations["destructiveHint"]
		if got.Annotations["readOnlyHint"] == listed.Changes || destructive || !said || got.Annotations["openWorldHint"] {
			t.Errorf("%s: hints %v", got.Name, got.Annotations)
		}
	}
}

// everyField has every field an element can be changed in, and an added one the three that cannot change as well.
const everyField = `"id":"a","x":0,"y":0,"width":120,"height":60,"label":"API","text":"Hello","start":"b","end":"c","strokeColor":"#1971c2",
	"backgroundColor":"#a5d8ff","points":[[0,0],[10,20]],"startArrowhead":"none","endArrowhead":"triangle","name":"Server","fontSize":20,
	"fontFamily":"normal","textAlign":"left","fillStyle":"solid","strokeWidth":2,"strokeStyle":"dotted","roughness":0,"opacity":80,"angle":0.1,
	"rounded":true,"locked":false,"link":"https://example.com","groupIds":["g"]`

type toolInput struct{ tool, input string }

// taken are inputs the tools take.
func taken(t *testing.T) []toolInput {
	t.Helper()
	add, _ := drawingtools.Lookup(drawingtools.AddElements)
	_, example, ok := strings.Cut(add.Description, "Example: ")
	if !ok {
		t.Fatalf("add_elements shows no example: %s", add.Description)
	}
	return []toolInput{
		{"list_drawings", ``},
		{"list_drawings", `null`},
		{"list_drawings", `{}`},
		{"create_drawing", `{"name":"Login"}`},
		{"create_drawing", `{"name":"Login","elements":` + example + `}`},
		{"create_drawing", `{"name":"Login","mermaid":"flowchart LR\n a --> b"}`},
		{"get_drawing", `{"drawing":"Login"}`},
		{"add_elements", `{"drawing":"Login","elements":` + example + `}`},
		{"add_elements", `{"drawing":"Login","layer":"bottom","elements":[
			{"type":"text","x":-10.5,"y":0,"text":"Hello","fontSize":28,"fontFamily":"code","textAlign":"center","angle":0.3},
			{"type":"line","x":0,"y":0,"points":[[0,0],[10,20.5],[30,0]],"strokeStyle":"dashed","strokeWidth":4,"opacity":50},
			{"type":"arrow","start":"a","end":"b","startArrowhead":"none","endArrowhead":"cardinality_one_or_many","elbowed":true},
			{"type":"frame","name":"Server","children":["a","b"]},
			{"type":"stickynote","x":0,"y":0,"width":200,"height":100,"label":"Todo","fillStyle":"cross-hatch","roughness":2,"rounded":true,"link":"https://example.com","locked":true,"groupIds":["g"]}]}`},
		{"create_drawing", `{"name":"Login","elements":[{"type":"arrow","elbowed":true,"children":["b"],` + everyField + `}]}`},
		{"add_elements", `{"drawing":"Login","elements":[{"type":"arrow","elbowed":true,"children":["b"],` + everyField + `}]}`},
		{"update_elements", `{"drawing":"Login","updates":[{` + everyField + `}]}`},
		{"add_mermaid", `{"drawing":"Login","mermaid":"sequenceDiagram\n A->>B: hi","x":0,"y":-20}`},
		{"update_elements", `{"drawing":"Login","updates":[{"id":"api","x":3,"label":"API 2"},{"id":"line","start":null,"end":""},{"id":"t","text":""}]}`},
		{"delete_elements", `{"drawing":"Login","ids":["api"]}`},
		{"delete_elements", `{"drawing":"Login","all":true}`},
		{"get_image", `{"drawing":"Login"}`},
		{"get_image", `{"drawing":"Login","ids":["api","db"]}`},
		{"rename_drawing", `{"drawing":"Login","name":"Sign in"}`},
		{"save_picture", `{"drawing":"Login"}`},
		{"save_picture", `{"drawing":"Login","format":"svg","dark":true,"transparent":true}`},
	}
}

func TestParseTakesWhatTheToolsTake(t *testing.T) {
	for _, c := range taken(t) {
		if _, _, err := drawingtools.Parse(c.tool, json.RawMessage(c.input)); err != nil {
			t.Errorf("%s %s: %v", c.tool, c.input, err)
		}
	}

	tool, in, err := drawingtools.Parse("add_elements", json.RawMessage(`{"drawing":"Login","layer":"bottom","elements":[{"type":"ellipse","id":"a","x":1.5,"y":2}]}`))
	if err != nil || tool.Name != "add_elements" || in.Drawing != "Login" || in.Layer != "bottom" || len(in.Elements) != 1 || string(in.Elements[0]) != `{"type":"ellipse","id":"a","x":1.5,"y":2}` {
		t.Fatalf("read as %+v %+v %v", tool, in, err)
	}
	if _, in, err = drawingtools.Parse("add_mermaid", json.RawMessage(`{"drawing":"Login","mermaid":"flowchart LR","x":0}`)); err != nil || in.Mermaid != "flowchart LR" || in.X == nil || *in.X != 0 || in.Y != nil {
		t.Fatalf("read as %+v %v", in, err)
	}
}

func TestParseSaysWhatIsWrong(t *testing.T) {
	for _, c := range []struct{ tool, input, says string }{
		{"delete_drawing", `{"drawing":"Login"}`, "delete_drawing"},
		{"get_drawing", `{}`, "drawing"},
		{"get_drawing", `{"drawing":" "}`, "drawing"},
		{"get_drawing", `{"drawing":7}`, "/drawing"},
		{"get_drawing", `{"drawing":"Login","full":true}`, "full"},
		{"get_drawing", `[1]`, "object"},
		{"get_drawing", `{"drawing":`, "JSON"},
		{"list_drawings", `{"query":"x"}`, "query"},
		{"create_drawing", `{}`, "name"},
		{"create_drawing", `{"name":"Login","elements":[{"type":"rectangle"}],"mermaid":"flowchart LR"}`, "not both"},
		{"create_drawing", `{"name":"Login","elements":[{"type":"star"}]}`, "/elements/0/type"},
		{"add_elements", `{"drawing":"Login","elements":[]}`, "/elements"},
		{"add_elements", `{"drawing":"Login","elements":[{"type":"text"},{"x":1}]}`, "/elements/1"},
		{"add_elements", `{"drawing":"Login","elements":["a box"]}`, "/elements/0"},
		{"add_elements", `{"drawing":"Login","elements":[{"type":"rectangle","color":"red"}]}`, "color"},
		{"add_elements", `{"drawing":"Login","elements":[{"type":"rectangle","x":"1"}]}`, "/elements/0/x"},
		// More than a number holds, and further out than the editor goes.
		{"add_elements", `{"drawing":"Login","elements":[{"type":"rectangle","x":1e999}]}`, "1e999"},
		{"add_elements", `{"drawing":"Login","elements":[{"type":"rectangle","x":1e9999999}]}`, "1e9999999"},
		{"add_elements", `{"drawing":"Login","elements":[{"type":"rectangle","x":1e9}]}`, "/elements/0/x"},
		{"add_elements", `{"drawing":"Login","elements":[{"type":"line","points":[[0,0]]}]}`, "/elements/0/points"},
		{"add_elements", `{"drawing":"Login","elements":[{"type":"line","points":[[0,0],[1]]}]}`, "/elements/0/points/1"},
		{"add_elements", `{"drawing":"Login","elements":[{"type":"arrow","endArrowhead":"spear"}]}`, "/elements/0/endArrowhead"},
		{"add_elements", `{"drawing":"Login","elements":[{"type":"arrow","start":null}]}`, "/elements/0/start"},
		{"add_mermaid", `{"drawing":"Login"}`, "mermaid"},
		{"add_mermaid", `{"drawing":"Login","mermaid":" \n"}`, "mermaid"},
		{"update_elements", `{"drawing":"Login","updates":[{"x":1}]}`, "/updates/0"},
		{"update_elements", `{"drawing":"Login","updates":[{"id":"a","colour":"red"}]}`, "colour"},
		{"update_elements", `{"drawing":"Login","updates":[{"id":"a","type":"ellipse"}]}`, "type"},
		{"delete_elements", `{"drawing":"Login"}`, "ids"},
		{"delete_elements", `{"drawing":"Login","ids":[]}`, "ids"},
		{"delete_elements", `{"drawing":"Login","ids":["a"],"all":true}`, "not both"},
		{"rename_drawing", `{"drawing":"Login"}`, "name"},
		{"save_picture", `{"drawing":"Login","format":"pdf"}`, "/format"},
	} {
		_, _, err := drawingtools.Parse(c.tool, json.RawMessage(c.input))
		var wrong *drawingtools.InputError
		if !errors.As(err, &wrong) || !strings.Contains(wrong.Msg, c.says) {
			t.Errorf("%s %s: %v, want an input error that names %s", c.tool, c.input, err, c.says)
		}
	}

	// A hundred wrong elements do not fill the Agent's context.
	many := `{"drawing":"Login","elements":[` + strings.Repeat(`{"type":"star"},`, 99) + `{"type":"star"}]}`
	if _, _, err := drawingtools.Parse("add_elements", json.RawMessage(many)); err == nil || len(err.Error()) > 3000 || !strings.Contains(err.Error(), "more") {
		t.Fatalf("a hundred mistakes: %d bytes: %v", len(err.Error()), err)
	}
}
