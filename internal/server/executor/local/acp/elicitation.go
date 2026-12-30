package acp

import (
	"cmp"
	"context"
	"encoding/json"
	"maps"
	"slices"
	"strconv"
	"strings"

	"loop-now/internal/server/executor"
)

// ElicitFunc answers a form during a prompt. The same cancellation causes apply as for PermissionFunc.
type ElicitRequest = executor.RuntimeQuestion
type ElicitAnswer = executor.PermissionAnswer
type ElicitFunc func(context.Context, ElicitRequest) ElicitAnswer

func (c *Client) SetElicitation(fn ElicitFunc) {
	c.mu.Lock()
	c.elicit = fn
	c.mu.Unlock()
}

type formParams struct {
	SessionID       string `json:"sessionId"`
	Mode            string `json:"mode"`
	RequestedSchema struct {
		Type       string                  `json:"type"`
		Properties map[string]formProperty `json:"properties"`
	} `json:"requestedSchema"`
}

type formProperty struct {
	Type        string       `json:"type"`
	Title       string       `json:"title"`
	Description string       `json:"description"`
	OneOf       []formChoice `json:"oneOf"`
	Enum        []string     `json:"enum"`
	Items       struct {
		AnyOf []formChoice `json:"anyOf"`
		Enum  []string     `json:"enum"`
	} `json:"items"`
}

type formChoice struct {
	Const *string `json:"const"`
	Title string  `json:"title"`
}

// Antigravity numbers its questions q1, q2, ..., q10. Other properties follow in lexical order.
func compareFields(a, b string) int {
	number := func(id string) int {
		if rest, ok := strings.CutPrefix(id, "q"); ok {
			if n, err := strconv.Atoi(rest); err == nil && n > 0 {
				return n
			}
		}
		return 0
	}
	i, j := number(a), number(b)
	switch {
	case i == j:
		return cmp.Compare(a, b)
	case i == 0:
		return 1
	case j == 0:
		return -1
	default:
		return cmp.Compare(i, j)
	}
}

func (p formParams) form() ElicitRequest {
	props := p.RequestedSchema.Properties
	var form ElicitRequest
	for _, id := range slices.SortedFunc(maps.Keys(props), compareFields) {
		if base, paired := strings.CutSuffix(id, "_other"); paired {
			if _, exists := props[base]; exists {
				continue
			}
		}
		field := props[id]
		q := executor.RuntimeQuestionItem{ID: id, Question: cmp.Or(field.Title, field.Description, id),
			AllowOther: props[id+"_other"].Type == "string", Options: []executor.RuntimeQuestionOption{}}
		choices, values := field.OneOf, field.Enum
		switch field.Type {
		case "array":
			q.MultiSelect = true
			choices, values = field.Items.AnyOf, field.Items.Enum
		case "string":
			if choices == nil && values == nil {
				q.AllowOther = true
			}
		default:
			continue
		}
		for _, choice := range choices {
			if choice.Const != nil {
				q.Options = append(q.Options, executor.RuntimeQuestionOption{ID: *choice.Const, Label: cmp.Or(choice.Title, *choice.Const)})
			}
		}
		if len(q.Options) == 0 {
			for _, v := range values {
				q.Options = append(q.Options, executor.RuntimeQuestionOption{ID: v, Label: v})
			}
		}
		if len(q.Options) > 0 || q.AllowOther {
			form.Questions = append(form.Questions, q)
		}
	}
	return form
}

func (p formParams) content(answer *executor.RuntimeQuestionAnswer) map[string]any {
	props := p.RequestedSchema.Properties
	content := map[string]any{}
	for _, a := range answer.Answers {
		if len(a.Selected) > 0 {
			if props[a.ID].Type == "array" {
				content[a.ID] = a.Selected
			} else {
				content[a.ID] = a.Selected[0]
			}
		}
		if a.Other != "" {
			key := a.ID
			if props[key+"_other"].Type == "string" {
				key += "_other"
			}
			content[key] = a.Other
		}
	}
	return content
}

// Always return a result. A JSON-RPC error makes agy fall back to asking in the next prompt.
func (c *Client) askElicitation(id, params json.RawMessage) {
	send := func(action string, content map[string]any) {
		result := map[string]any{"action": action}
		if content != nil {
			result["content"] = content
		}
		_ = c.send(map[string]any{"jsonrpc": "2.0", "id": id, "result": result})
	}
	var p formParams
	if json.Unmarshal(params, &p) != nil || (p.Mode != "" && p.Mode != "form") || p.RequestedSchema.Type != "object" {
		send("decline", nil)
		return
	}
	form := p.form()
	c.mu.Lock()
	fn, t := c.elicit, c.turn
	if fn == nil || len(form.Questions) == 0 {
		c.mu.Unlock()
		send("decline", nil)
		return
	}
	if c.closed || t == nil || (p.SessionID != "" && p.SessionID != t.sessionID) {
		c.mu.Unlock()
		send("cancel", nil)
		return
	}
	ctx, cancel := context.WithCancelCause(context.Background())
	key := string(id)
	if c.asking == nil {
		c.asking = map[string]context.CancelCauseFunc{}
	}
	c.asking[key] = cancel
	c.mu.Unlock()
	go func() {
		defer cancel(nil)
		t.mu.Lock()
		stopped := t.cancelled
		t.mu.Unlock()
		var a ElicitAnswer
		if !stopped && ctx.Err() == nil {
			a = fn(ctx, form)
		}
		c.mu.Lock()
		delete(c.asking, key)
		c.mu.Unlock()
		switch {
		case stopped || ctx.Err() != nil || a.Cancelled:
			send("cancel", nil)
		case a.Approved && a.QuestionAnswer != nil:
			send("accept", p.content(a.QuestionAnswer))
		default:
			send("decline", nil)
		}
	}()
}
