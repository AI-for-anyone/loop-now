package acp_test

import (
	"context"
	"testing"
	"time"

	"loop-now/internal/server/executor"
	"loop-now/internal/server/executor/local/acp"
	"loop-now/internal/server/executor/local/runturn"
	"loop-now/internal/server/messageimage"
)

func TestElicitationWireAnswers(t *testing.T) {
	h := newHarness(t, "agy")
	c, _ := h.start(acp.Options{})
	session := newSession(t, c, h)
	if r := prompt(t, c, session, "fake:elicit", nil); r.Text != `{"action":"decline"}` {
		t.Fatalf("no handler: %+v", r)
	}
	type item = executor.RuntimeQuestionItemAnswer
	for _, tc := range []struct {
		prompt  string
		answers []item
		want    string
	}{
		{"fake:elicit", []item{{ID: "q1", Selected: []string{"opt_0"}}}, `{"action":"accept","content":{"q1":"opt_0"}}`},
		{"fake:elicit", []item{{ID: "q1", Other: "else"}}, `{"action":"accept","content":{"q1_other":"else"}}`},
		{"fake:elicit multi", []item{{ID: "q1", Selected: []string{"b"}}}, `{"action":"accept","content":{"q1":["b"]}}`},
		{"fake:elicit both", []item{{ID: "q1", Selected: []string{"opt_1"}, Other: "notes"}, {ID: "q2", Selected: []string{"a", "b"}, Other: "more"}},
			`{"action":"accept","content":{"q1":"opt_1","q1_other":"notes","q2":["a","b"],"q2_other":"more"}}`},
		{"fake:elicit text", []item{{ID: "q1", Other: "my project"}}, `{"action":"accept","content":{"q1":"my project"}}`},
		{"fake:elicit url", nil, `{"action":"decline"}`},
		{"fake:elicit", nil, `{"action":"decline"}`},
	} {
		asked := make(chan acp.ElicitRequest, 1)
		c.SetElicitation(func(_ context.Context, q acp.ElicitRequest) acp.ElicitAnswer {
			asked <- q
			if tc.answers == nil {
				return acp.ElicitAnswer{}
			}
			return acp.ElicitAnswer{Approved: true, QuestionAnswer: &executor.RuntimeQuestionAnswer{Answers: tc.answers}}
		})
		r := prompt(t, c, session, tc.prompt, nil)
		if r.Outcome != runturn.OutcomeCompleted || r.Text != tc.want {
			t.Fatalf("%s: %+v, want %s", tc.prompt, r, tc.want)
		}
		if tc.prompt == "fake:elicit url" {
			if len(asked) != 0 {
				t.Fatal("URL mode asked a form question")
			}
			continue
		}
		select {
		case q := <-asked:
			if len(q.Questions) == 0 || !q.Questions[0].AllowOther || q.Questions[0].Options == nil {
				t.Fatalf("form: %+v", q)
			}
			if tc.prompt == "fake:elicit both" && (len(q.Questions) != 2 || q.Questions[0].MultiSelect || !q.Questions[1].MultiSelect ||
				q.Questions[0].Options[0].Label != "(Recommended) Tests only" || q.Questions[1].Options[0].ID != "a") {
				t.Fatalf("choices: %+v", q)
			}
		default:
			t.Fatal("missing form")
		}
	}
	if r := prompt(t, c, session, "fake:images", nil, messageimage.Encode("image/png", []byte("png"))); r.Outcome != runturn.OutcomeCompleted || r.Text != "images=1" {
		t.Fatalf("image after skip: %+v", r)
	}
}

func TestElicitationStopsWithPromptOrProcess(t *testing.T) {
	for _, cause := range []*executor.PermissionCancel{executor.CancelReplyStopped, executor.CancelProcessExited, executor.CancelReplyEnded} {
		t.Run(cause.Reason, func(t *testing.T) {
			h := newHarness(t, "agy")
			c, _ := h.start(acp.Options{})
			session := newSession(t, c, h)
			asked := make(chan struct{})
			stopped := make(chan error, 1)
			c.SetElicitation(func(ctx context.Context, _ acp.ElicitRequest) acp.ElicitAnswer {
				close(asked)
				<-ctx.Done()
				stopped <- context.Cause(ctx)
				return acp.ElicitAnswer{}
			})
			promptCtx, end := context.WithCancel(ctx(t))
			defer end()
			done := make(chan runturn.Result, 1)
			go func() { r, _ := c.Prompt(promptCtx, session, "fake:elicit", &sink{}); done <- r }()
			select {
			case <-asked:
			case <-time.After(5 * time.Second):
				t.Fatal("no question")
			}
			switch cause {
			case executor.CancelReplyStopped:
				if err := c.Cancel(); err != nil {
					t.Fatal(err)
				}
			case executor.CancelProcessExited:
				c.Kill()
			case executor.CancelReplyEnded:
				end()
			}
			select {
			case got := <-stopped:
				if got != cause {
					t.Fatalf("got %v, want %v", got, cause)
				}
			case <-time.After(5 * time.Second):
				t.Fatal("question still waiting")
			}
			if r := result(t, done); cause == executor.CancelReplyStopped && (r.Outcome != runturn.OutcomeAborted || r.Text != `{"action":"cancel"}`) {
				t.Fatalf("cancel reply: %+v", r)
			}
		})
	}
}
