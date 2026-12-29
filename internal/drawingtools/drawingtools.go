// Package drawingtools defines the tools every Agent of a project draws with: their names, what the model is told about
// them, their input schemas, which of them change something, and how their input is read. loopctl's MCP server lists them
// and the server checks and runs them, so both always agree.
package drawingtools

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"

	"github.com/santhosh-tekuri/jsonschema/v6"
)

// ServerName is the MCP server's name in the CLIs' configuration; Claude Code calls its tools mcp__<name>__<tool>.
const ServerName = "loop-now-drawings"

// Tool names.
const (
	ListDrawings   = "list_drawings"
	CreateDrawing  = "create_drawing"
	GetDrawing     = "get_drawing"
	AddElements    = "add_elements"
	AddMermaid     = "add_mermaid"
	UpdateElements = "update_elements"
	DeleteElements = "delete_elements"
	GetImage       = "get_image"
	RenameDrawing  = "rename_drawing"
	SavePicture    = "save_picture"
)

// Tool is one drawing tool. None of them asks the person, in no permission mode: a drawing is the project's, everyone
// sees a change at once, old versions are kept, and no tool deletes a drawing.
type Tool struct {
	Name string
	// Description and InputSchema are what the model is told. Every Agent of a project pays for them on every turn, so
	// they say only what is needed to use the tool right.
	Description string
	InputSchema json.RawMessage
	// Changes: it changes a drawing or writes a file. The other tools only read.
	Changes bool

	check func() *jsonschema.Schema // what Parse checks the input with
}

// object is the schema of an object with these properties. With strict it takes no others, which the model need not be
// told: Parse says so when it matters.
func object(strict bool, props string, required ...string) string {
	s := `{"type": "object", "properties": {` + props + `}`
	if len(required) > 0 {
		req, _ := json.Marshal(required)
		s += `, "required": ` + string(req)
	}
	if strict {
		s += `, "additionalProperties": false`
	}
	return s + `}`
}

// field is one field of an element.
type field struct {
	name string
	// told is its schema for the model. check is the one its value has to match, where that says more than told.
	told, check string
	// adding: only an element that is added has it; an update cannot change it.
	adding bool
}

const (
	arrowheads = `"enum": ["none", "arrow", "triangle", "bar", "circle", "circle_outline", "diamond", "cardinality_one", "cardinality_many", "cardinality_one_or_many", "cardinality_zero_or_one", "cardinality_zero_or_many"]`
	// coordinate: the editor calls what is further out too large.
	coordinate = `{"type": "number", "minimum": -1000000, "maximum": 1000000}`
	// canLetGo is an end of an arrow in an update: null or "" lets go of what it is attached to.
	canLetGo = `{"type": ["string", "null"]}`
	idCheck  = `{"type": "string", "minLength": 1, "maxLength": 200}`
)

// elementFields are the fields of an element, those of the editor's own names in the editor's meaning.
var elementFields = []field{
	{name: "type", adding: true, told: `{"type": "string", "enum": ["rectangle", "ellipse", "diamond", "text", "arrow", "line", "frame", "stickynote"]}`},
	{name: "id", told: `{"type": "string", "description": "Your own, new id, for arrows and later changes"}`, check: idCheck},
	{name: "x", told: `{"type": "number"}`, check: coordinate},
	{name: "y", told: `{"type": "number"}`, check: coordinate},
	{name: "width", told: `{"type": "number"}`, check: coordinate},
	{name: "height", told: `{"type": "number"}`, check: coordinate},
	{name: "angle", told: `{"type": "number", "description": "Radians"}`, check: coordinate},
	{name: "text", told: `{"type": "string", "description": "For type text"}`},
	{name: "label", told: `{"type": "string", "description": "Text in a shape or on an arrow"}`},
	{name: "start", told: `{"type": "string", "description": "Arrow: id it starts from"}`},
	{name: "end", told: `{"type": "string", "description": "Arrow: id it points to"}`},
	{name: "startArrowhead", told: `{"type": "string", ` + arrowheads + `}`},
	{name: "endArrowhead", told: `{"type": "string", "description": "Same values; arrow by default"}`, check: `{"type": "string", ` + arrowheads + `}`},
	{name: "elbowed", adding: true, told: `{"type": "boolean", "description": "Arrow with right angles"}`},
	{name: "points", told: `{"type": "array", "items": {"type": "array", "items": {"type": "number"}}, "description": "Line or arrow: [x, y] pairs from its x and y, the first [0, 0]"}`,
		check: `{"type": "array", "minItems": 2, "items": {"type": "array", "minItems": 2, "maxItems": 2, "items": ` + coordinate + `}}`},
	{name: "children", adding: true, told: `{"type": "array", "items": {"type": "string"}, "description": "Frame: ids in it"}`},
	{name: "name", told: `{"type": "string", "description": "Frame: its title"}`},
	{name: "strokeColor", told: `{"type": "string", "description": "Such as #1971c2"}`},
	{name: "backgroundColor", told: `{"type": "string", "description": "Fill, such as #a5d8ff"}`},
	{name: "fillStyle", told: `{"type": "string", "enum": ["solid", "hachure", "cross-hatch", "zigzag"]}`},
	{name: "strokeWidth", told: `{"type": "number", "description": "1, 2 or 4"}`, check: `{"type": "number", "exclusiveMinimum": 0, "maximum": 100}`},
	{name: "strokeStyle", told: `{"type": "string", "enum": ["solid", "dashed", "dotted"]}`},
	{name: "roughness", told: `{"type": "number", "description": "0 clean, 1 hand-drawn, 2 sketchy"}`, check: `{"type": "number", "minimum": 0, "maximum": 2}`},
	{name: "opacity", told: `{"type": "number", "description": "0 to 100"}`, check: `{"type": "number", "minimum": 0, "maximum": 100}`},
	{name: "rounded", told: `{"type": "boolean"}`},
	{name: "fontSize", told: `{"type": "number", "description": "16 small, 20 normal, 28 large"}`, check: `{"type": "number", "minimum": 1, "maximum": 1000}`},
	{name: "fontFamily", told: `{"type": "string", "enum": ["hand", "normal", "code"]}`},
	{name: "textAlign", told: `{"type": "string", "enum": ["left", "center", "right"]}`},
	{name: "link", told: `{"type": "string"}`},
	{name: "locked", told: `{"type": "boolean"}`},
	{name: "groupIds", told: `{"type": "array", "items": {"type": "string"}}`},
}

// toldElements is the schema of a list of elements for the model, addedElements the one it is checked with, and
// updatedElements the one a list of updates is checked with.
func toldElements() string {
	return elementList(false, "type", func(f field) string { return f.told })
}

func addedElements() string { return elementList(true, "type", field.checked) }

func updatedElements() string {
	return elementList(true, "id", func(f field) string {
		switch {
		case f.adding:
			return ""
		case f.name == "start" || f.name == "end":
			return canLetGo
		}
		return f.checked()
	})
}

func (f field) checked() string {
	if f.check != "" {
		return f.check
	}
	return f.told
}

// elementList is the schema of a list of elements with the fields of which schema gives one.
func elementList(strict bool, required string, schema func(field) string) string {
	var props []string
	for _, f := range elementFields {
		if s := schema(f); s != "" {
			props = append(props, `"`+f.name+`": `+s)
		}
	}
	return `{"type": "array", "minItems": 1, "items": ` + object(strict, strings.Join(props, ", "), required) + `}`
}

const (
	drawing = `"drawing": {"type": "string", "description": "Its id or name"}`
	name    = `"name": {"type": "string"}`
	mermaid = `"mermaid": {"type": "string", "description": "Mermaid source, without code fences"}`
	layer   = `"layer": {"type": "string", "enum": ["top", "bottom"], "description": "bottom: behind what is there"}`
)

// input is a tool's input: its properties as the model is told of them, as they are checked where that says more, and
// which of them it needs.
type input struct {
	told, checked string
	required      []string
}

func newTool(toolName string, changes bool, description string, in input) Tool {
	if in.checked == "" {
		in.checked = in.told
	}
	var told bytes.Buffer
	if err := json.Compact(&told, []byte(object(false, in.told, in.required...))); err != nil {
		panic("drawingtools: bad schema of " + toolName + ": " + err.Error())
	}
	return Tool{Name: toolName, Description: description, InputSchema: told.Bytes(), Changes: changes, check: sync.OnceValue(func() *jsonschema.Schema {
		doc, err := jsonschema.UnmarshalJSON(strings.NewReader(object(true, in.checked, in.required...)))
		if err != nil {
			panic("drawingtools: bad schema of " + toolName + ": " + err.Error())
		}
		c := jsonschema.NewCompiler()
		if err := c.AddResource(toolName, doc); err != nil {
			panic("drawingtools: bad schema of " + toolName + ": " + err.Error())
		}
		return c.MustCompile(toolName)
	})}
}

var tools = []Tool{
	newTool(ListDrawings, false, "List the project's drawings, last changed first, and which one the person has open beside this conversation.", input{}),
	newTool(CreateDrawing, true, "Make a drawing. Give elements or mermaid to draw in it at once.", input{
		told:     name + `, "elements": {"type": "array", "items": {"type": "object"}, "description": "As in add_elements"}, ` + mermaid,
		checked:  name + `, "elements": ` + addedElements() + `, ` + mermaid,
		required: []string{"name"},
	}),
	newTool(GetDrawing, false, "Read a drawing: its elements, their bounds, and what the person changed since you last changed it. Do it before you change a drawing that was there already.",
		input{told: drawing, required: []string{"drawing"}}),
	newTool(AddElements, true, "Add shapes, texts, lines, arrows and frames to a drawing; later ones lie on top. Pixels, x to the right, y down. A shape without a size fits its label. "+
		"An arrow with start and end needs no x, y or points, and follows its shapes. Leave 100 px between connected shapes, 200 when their arrow has a label. "+
		`Example: [{"type":"rectangle","id":"api","x":0,"y":0,"label":"API","backgroundColor":"#a5d8ff"},{"type":"ellipse","id":"db","x":360,"y":0,"label":"Database"},{"type":"arrow","start":"api","end":"db","label":"SQL"}]`, input{
		told:     drawing + `, "elements": ` + toldElements() + `, ` + layer,
		checked:  drawing + `, "elements": ` + addedElements() + `, ` + layer,
		required: []string{"drawing", "elements"},
	}),
	newTool(AddMermaid, true, "Add a Mermaid diagram to a drawing, as shapes that can be changed, laid out for you: the easiest way to a large flowchart, sequence, class, ER, state or gantt diagram.", input{
		told:     drawing + `, ` + mermaid + `, "x": {"type": "number", "description": "By default right of what is there"}, "y": {"type": "number"}`,
		checked:  drawing + `, ` + mermaid + `, "x": ` + coordinate + `, "y": ` + coordinate,
		required: []string{"drawing", "mermaid"},
	}),
	newTool(UpdateElements, true, "Change elements of a drawing: move, resize, restyle, reword, reconnect. A label and attached arrows follow their shape, what is in a frame follows the frame.", input{
		told: drawing + `, "updates": {"type": "array", "items": {"type": "object", "properties": {"id": {"type": "string"}}, "required": ["id"]}, ` +
			`"description": "For each its id and only what changes, named as in add_elements; start or end \"\" lets an arrow go. type, elbowed and children cannot change"}`,
		checked:  drawing + `, "updates": ` + updatedElements(),
		required: []string{"drawing", "updates"},
	}),
	newTool(DeleteElements, true, "Delete elements of a drawing, with their labels.", input{
		told:     drawing + `, "ids": {"type": "array", "items": {"type": "string"}}, "all": {"type": "boolean", "description": "Instead of ids: empty the drawing"}`,
		required: []string{"drawing"},
	}),
	newTool(GetImage, false, "See a drawing as a picture. Look at it after you drew, and correct what overlaps or is cut off.", input{
		told:     drawing + `, "ids": {"type": "array", "items": {"type": "string"}, "description": "Only these elements"}`,
		required: []string{"drawing"},
	}),
	newTool(RenameDrawing, true, "Rename a drawing.", input{told: drawing + `, ` + name, required: []string{"drawing", "name"}}),
	newTool(SavePicture, true, "Save a drawing as a picture file, for use elsewhere, and get the file's path.", input{
		told: drawing + `, "format": {"type": "string", "enum": ["png", "svg"], "description": "png by default"}, "dark": {"type": "boolean"}, ` +
			`"transparent": {"type": "boolean", "description": "Without the background"}`,
		required: []string{"drawing"},
	}),
}

// List returns every tool, in the order they are listed to the model.
func List() []Tool { return append([]Tool(nil), tools...) }

// MCPTool is a tool as an MCP server lists it (tools/list).
type MCPTool struct {
	Name        string          `json:"name"`
	Description string          `json:"description"`
	InputSchema json.RawMessage `json:"inputSchema"`
	Annotations MCPAnnotations  `json:"annotations"`
}

// MCPAnnotations are a tool's MCP hints. Nothing it does is destructive (an old version is kept) or leaves this
// computer; both are said, since a client takes them for true when they are missing.
type MCPAnnotations struct {
	ReadOnly    bool `json:"readOnlyHint"`
	Destructive bool `json:"destructiveHint"`
	OpenWorld   bool `json:"openWorldHint"`
}

// MCPList returns every tool as loopctl's drawings MCP server lists it.
func MCPList() []MCPTool {
	out := make([]MCPTool, 0, len(tools))
	for _, t := range tools {
		out = append(out, MCPTool{Name: t.Name, Description: t.Description, InputSchema: t.InputSchema, Annotations: MCPAnnotations{ReadOnly: !t.Changes}})
	}
	return out
}

// Lookup returns the tool with this name.
func Lookup(name string) (Tool, bool) {
	for _, t := range tools {
		if t.Name == name {
			return t, true
		}
	}
	return Tool{}, false
}

// Input is a tool's arguments, read and checked; a tool's schema says which of them it takes.
type Input struct {
	Drawing string `json:"drawing"` // an id, or a name
	Name    string `json:"name"`
	// Elements and Updates are as they were given: each has only fields its schema knows, of the right kind. Whether they
	// fit together (an id that is not there, an arrow without ends) is found out when they are drawn.
	Elements    []json.RawMessage `json:"elements"`
	Updates     []json.RawMessage `json:"updates"`
	Mermaid     string            `json:"mermaid"`
	X           *float64          `json:"x"`
	Y           *float64          `json:"y"`
	Layer       string            `json:"layer"`
	IDs         []string          `json:"ids"`
	All         bool              `json:"all"`
	Format      string            `json:"format"`
	Dark        bool              `json:"dark"`
	Transparent bool              `json:"transparent"`
}

// InputError says what is wrong with a tool's input, for the model.
type InputError struct{ Msg string }

func (e *InputError) Error() string { return e.Msg }

func bad(format string, a ...any) error { return &InputError{Msg: fmt.Sprintf(format, a...)} }

// Parse reads and checks a tool's input; an unknown tool or wrong input is an *InputError.
func Parse(name string, raw json.RawMessage) (Tool, Input, error) {
	t, ok := Lookup(name)
	if !ok {
		return t, Input{}, bad("There is no drawing tool %q.", name)
	}
	if raw = bytes.TrimSpace(raw); len(raw) == 0 || bytes.Equal(raw, []byte("null")) {
		raw = json.RawMessage("{}")
	}
	// Read as float64, which refuses a number that is none any more (1e999).
	var value any
	if err := json.Unmarshal(raw, &value); err != nil {
		return t, Input{}, bad("The input of %s cannot be read as JSON: %v.", name, err)
	}
	if err := t.check().Validate(value); err != nil {
		return t, Input{}, bad("The input of %s is not what it takes:\n%s", name, mistakes(err))
	}
	var in Input
	if err := json.Unmarshal(raw, &in); err != nil {
		return t, in, bad("The input of %s cannot be read: %v.", name, err)
	}
	blank := func(s string) bool { return strings.TrimSpace(s) == "" }
	switch {
	case name != ListDrawings && name != CreateDrawing && blank(in.Drawing):
		return t, in, bad("%s needs drawing, the id or the name of a drawing (list_drawings).", name)
	case (name == CreateDrawing || name == RenameDrawing) && blank(in.Name):
		return t, in, bad("%s needs a name for the drawing.", name)
	case name == CreateDrawing && in.Elements != nil && in.Mermaid != "":
		return t, in, bad("Give create_drawing elements or mermaid, not both; add the other afterwards.")
	case name == AddMermaid && blank(in.Mermaid):
		return t, in, bad("add_mermaid needs mermaid, the source of the diagram.")
	case name == DeleteElements && len(in.IDs) == 0 && !in.All:
		return t, in, bad("delete_elements needs ids, or all to empty the drawing.")
	case name == DeleteElements && len(in.IDs) > 0 && in.All:
		return t, in, bad("Give delete_elements ids or all, not both.")
	}
	return t, in, nil
}

// maxMistakes is how many mistakes of one input are told.
const maxMistakes = 12

// mistakes are the lines that say what does not match the schema and where, without the schema's own address.
func mistakes(err error) string {
	var wrong *jsonschema.ValidationError
	if !errors.As(err, &wrong) {
		return err.Error()
	}
	lines := strings.Split(wrong.Error(), "\n")[1:]
	if n := len(lines) - maxMistakes; n > 0 {
		lines = append(lines[:maxMistakes], fmt.Sprintf("- and %d more", n))
	}
	return strings.Join(lines, "\n")
}
