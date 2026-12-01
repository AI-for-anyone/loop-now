package tasks

import (
	"context"
	"testing"

	"loop-now/internal/server/db"
	"loop-now/internal/server/prompts"
	"loop-now/internal/server/store"
	"loop-now/internal/server/taskruntime"
)

// A task step uses Chrome when its Agent could when the task started, with or without a workspace; changing the Agent
// later does not change the step.
func TestTaskInstanceUsesAgentChromeAccessAtStart(t *testing.T) {
	svc, taskID, p := fixture(t, false)
	ctx := context.Background()
	on, off := true, false
	agent, err := svc.Store.UpdateAgent(ctx, p.ID, store.AgentPatch{ChromeAccess: &on})
	if err != nil {
		t.Fatal(err)
	}
	var captured taskruntime.Configuration
	err = svc.Store.Pool.InTx(ctx, func(tx *db.Tx) error {
		project := prompts.ProjectRules{ID: *agent.ProjectID}
		if err := tx.QueryRow(ctx, `SELECT prompt,prompt_version FROM projects WHERE id=$1`, project.ID).Scan(&project.Prompt, &project.Version); err != nil {
			return err
		}
		c, err := svc.Store.CaptureTaskAgent(ctx, tx, p.ID, p.RuntimeID, project)
		captured = c.Configuration
		return err
	})
	if err != nil || !captured.ChromeAccess {
		t.Fatalf("captured: %v %v", captured.ChromeAccess, err)
	}
	scope, err := taskruntime.TaskScope(p.ID, taskID)
	if err != nil {
		t.Fatal(err)
	}
	snap, err := taskruntime.Capture(scope, p.RuntimeID, taskruntime.CaptureInput{Configuration: captured, Credentials: taskruntime.Credentials{Model: map[string]string{}, CLI: map[string]taskruntime.CredentialPayload{}}})
	if err != nil {
		t.Fatal(err)
	}
	data, err := snap.Encode()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Store.Pool.Exec(ctx, `UPDATE task_instances SET snapshot=$2 WHERE id=$1`, p.RuntimeID, data); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Store.UpdateAgent(ctx, p.ID, store.AgentPatch{ChromeAccess: &off}); err != nil {
		t.Fatal(err)
	}
	got, err := (&Source{Store: svc.Store}).ExecutionSnapshot(ctx, p.RuntimeID)
	if err != nil || !got.ChromeAccess {
		t.Fatalf("the step's Chrome access: %v %v", got.ChromeAccess, err)
	}
}
