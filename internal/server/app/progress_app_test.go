package app_test

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/auth"
	"loop-now/internal/server/drawings"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/inbox"
	"loop-now/internal/server/taskmodel"
	"loop-now/internal/server/workflow"
)

// wantProgress waits until these words are in the project's progress drawing, and those that begin with "-" are not.
func (s *server) wantProgress(project uuid.UUID, when string, want ...string) {
	s.t.Helper()
	var texts []string
	for deadline := time.Now().Add(10 * time.Second); time.Now().Before(deadline); time.Sleep(20 * time.Millisecond) {
		texts = s.progressTexts(project)
		if !slices.ContainsFunc(want, func(w string) bool {
			w, not := strings.CutPrefix(w, "-")
			return slices.ContainsFunc(texts, func(text string) bool { return strings.Contains(text, w) }) == not
		}) {
			return
		}
	}
	s.t.Fatalf("%s: want %q in the progress drawing, it says %q", when, want, texts)
}

func (s *server) progressTexts(project uuid.UUID) []string {
	s.t.Helper()
	d, ok, err := s.a.Store.ProgressDrawing(context.Background(), project)
	if err != nil {
		s.t.Fatal(err)
	}
	if !ok || d.DeletedAt != nil {
		return nil
	}
	c, err := s.a.API.Drawings.Open(context.Background(), d.ID)
	if err != nil {
		s.t.Fatal(err)
	}
	var texts []string
	for _, raw := range c.Elements {
		var e struct {
			Type         string
			OriginalText string
		}
		if err := json.Unmarshal(raw, &e); err != nil {
			s.t.Fatal(err)
		}
		if e.Type == "text" {
			texts = append(texts, e.OriginalText)
		}
	}
	return texts
}

// Whatever happens to a task is in the project's progress drawing soon after, and nobody had to ask for it.
func TestProgressFollowsTasks(t *testing.T) {
	w := newWorld(t)
	// Keep the first step running through all three dialogs, independent of the drawing refresh interval.
	release := filepath.Join(t.TempDir(), "release")
	t.Setenv("FAKEPI_HOLD_FILE", release)
	w.cfg.ExecEnvPassthrough = append(w.cfg.ExecEnvPassthrough, "FAKEPI_HOLD_FILE")
	s := w.start(nil)
	stopped := false
	defer func() {
		if !stopped {
			s.stop()
		}
	}()
	ctx := context.Background()
	_, manager := s.createAgent("Manager")
	_, agent := s.createAgent("Worker")
	project := decode[apitypes.Context](t, s.must(200, "GET", "/context", nil)).Project.ID
	s.must(200, "PUT", "/projects/"+project.String()+"/manager", map[string]any{"agentId": manager.ID})
	body, err := s.a.Tasks.Create(ctx, auth.Principal{Kind: auth.KindAgent, ID: manager.ID}, taskmodel.CreateInput{ActionID: uuid.New(), Title: "Build the thing", Request: map[string]any{}, Workflow: workflow.Definition{
		StartStepID: "work",
		Steps: []workflow.Step{
			{ID: "work", Title: "Work on it", Description: "Build it", AgentID: agent.ID, InputFields: []workflow.Field{}, OutputFields: []workflow.Field{}, Inputs: map[string]workflow.Source{}},
			{ID: "check", Title: "Check it", Description: " !sleep=100ms", AgentID: agent.ID, InputFields: []workflow.Field{}, OutputFields: []workflow.Field{}, Inputs: map[string]workflow.Source{}},
		},
		Edges: []workflow.Edge{{ID: "done", From: "work", To: "check", Label: "Done"}},
	}})
	if err != nil {
		t.Fatal(err)
	}
	var created taskmodel.Detail
	if err := json.Unmarshal(body, &created); err != nil {
		t.Fatal(err)
	}
	id := created.Task.ID
	s.wantProgress(project, "a task was made", "Default project progress", "#1 Build the thing")

	running := taskWait(t, s, id, func(d taskmodel.Detail) bool {
		return d.Task.Status == "running" && len(d.Nodes[0].RunIDs) > 0 && s.a.Executor.Process(d.Nodes[0].RuntimeID).State == "busy"
	})
	node := running.Nodes[0]
	s.wantProgress(project, "it runs", "0/2 · Work on it")

	// An approval, asked and answered while the step runs.
	request := uuid.Must(uuid.NewV7())
	answered := make(chan executor.PermissionAnswer, 1)
	go func() {
		answered <- s.a.API.Permissions.AskPermission(ctx, executor.PermissionAsk{ID: request, AgentID: node.RuntimeID, RunID: node.RunIDs[0], Runtime: "pi", Kind: executor.PermissionCommand, Title: "Run make", Command: "make"})
	}()
	s.wantProgress(project, "it asks for an approval", "Waiting for your approval")
	if _, err := s.a.API.Permissions.Answer(ctx, request, true, "", executor.AnsweredThisComputer); err != nil {
		t.Fatal(err)
	}
	<-answered
	s.wantProgress(project, "the approval was given", "0/2 · Work on it")

	// A runtime question uses the same channel but shows the question itself on the drawing.
	formID := uuid.Must(uuid.NewV7())
	go func() {
		answered <- s.a.API.Permissions.AskPermission(t.Context(), executor.PermissionAsk{
			ID: formID, AgentID: node.RuntimeID, RunID: node.RunIDs[0], Runtime: "antigravity", Kind: executor.PermissionQuestion,
			Question: &executor.RuntimeQuestion{Questions: []executor.RuntimeQuestionItem{
				{ID: "q1", Question: "Which checks?", AllowOther: true, Options: []executor.RuntimeQuestionOption{}},
			}},
		})
	}()
	s.wantProgress(project, "the runtime asks", "Waiting for you · Which checks?", "-Waiting for your approval")
	s.must(200, "POST", "/permission-requests/"+formID.String()+"/answer", map[string]any{"decision": "approve", "reason": "All checks"})
	if got := <-answered; !got.Approved || got.QuestionAnswer == nil || got.QuestionAnswer.Answers[0].Other != "All checks" {
		t.Fatalf("runtime answer: %+v", got)
	}
	s.wantProgress(project, "the runtime got an answer", "0/2 · Work on it", "-Which checks?")

	principal := auth.Principal{Kind: auth.KindAgent, ID: agent.ID, TaskID: id, RuntimeID: node.RuntimeID}
	question, err := s.a.API.Inbox.Send(ctx, principal, "@console", "Which one?", "queue", inbox.QuestionInput{Options: []string{"This", "That"}, NodeRunID: node.ID})
	if err != nil {
		t.Fatal(err)
	}
	s.wantProgress(project, "it asks a question", "Waiting for you · Which one?")
	s.must(201, "POST", "/inbox/messages/"+question.ID.String()+"/reply", map[string]any{"optionId": "1"})
	s.wantProgress(project, "the question was answered", "0/2 · Work on it")

	if _, err := s.a.Tasks.Submit(ctx, principal, id, node.ID, taskmodel.SubmitInput{ActionID: uuid.New(), Output: map[string]any{}, EdgeID: new("done")}); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(release, nil, 0600); err != nil {
		t.Fatal(err)
	}
	// The second step submits nothing, so it blocks.
	taskWait(t, s, id, func(d taskmodel.Detail) bool { return d.Task.Status == "blocked" })
	s.wantProgress(project, "the second step is blocked", "Stuck · Check it", "-Work on it")

	d, _, err := s.a.Store.ProgressDrawing(ctx, project)
	if err != nil {
		t.Fatal(err)
	}
	// A person and then an Agent write on it, which keeps an old version.
	for _, by := range []drawings.Actor{drawings.Person(), drawings.Agent(agent.ID, "Worker")} {
		note := fmt.Sprintf(`{"id":"note-%s","type":"text","x":900,"y":900,"width":80,"height":25,"text":"note","originalText":"note","version":1,"versionNonce":1,"isDeleted":false}`, by.Kind)
		if _, err := s.a.API.Drawings.Apply(ctx, d.ID, by, drawings.Change{Elements: []json.RawMessage{json.RawMessage(note)}}); err != nil {
			t.Fatal(err)
		}
	}
	s.must(200, "PATCH", "/projects/"+project.String(), map[string]any{"name": "Other name"})
	s.wantProgress(project, "the project was renamed", "Other name progress", "-Default project progress")
	versions, err := s.a.API.Drawings.Versions(ctx, d.ID)
	if err != nil || len(versions) != 1 {
		t.Fatalf("old versions: %v, %v", versions, err)
	}
	if _, err := s.a.API.Drawings.Restore(ctx, d.ID, versions[0].ID, drawings.Person()); err != nil {
		t.Fatal(err)
	}
	s.wantProgress(project, "an old version was restored", "Other name progress", "-Default project progress", "Stuck · Check it")

	// After a restart, what changed meanwhile is in it.
	s.stop()
	stopped = true
	s = w.start(nil)
	stopped = false
	if _, err := s.a.Tasks.Cancel(ctx, auth.Console(), id, taskmodel.CancelInput{ActionID: uuid.New()}); err != nil {
		t.Fatal(err)
	}
	s.wantProgress(project, "the task was cancelled", "Other name progress", "-Build the thing", "-Stuck")
}
