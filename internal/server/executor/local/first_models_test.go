package local

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/executor"
	"loop-now/internal/server/messageimage"
)

// A task's step never asks the catalog for its model, except for a picture: right after the start, when its CLI has not
// listed the model yet, it waits for that instead of saying that the model takes no pictures. Stopped meanwhile, it ends.
func TestPictureForAStepWaitsForTheFirstModelList(t *testing.T) {
	models := newShiftingModels()
	h := newCodexHarness(t, func(o *Options) { o.Models = models })
	id := h.codexAgent(nil)
	send := func(run uuid.UUID) executor.Result {
		res, err := h.e.Execute(context.Background(), executor.Request{AgentID: id, RunID: run, Message: "fake:images",
			Images: []messageimage.Content{messageimage.Encode("image/png", []byte("png"))}}, newSink())
		if err != nil {
			t.Fatal(err)
		}
		return res
	}

	asked := make(chan struct{})
	models.await = func(ctx context.Context, _, _ string) bool {
		close(asked)
		<-ctx.Done()
		return true
	}
	run := uuid.Must(uuid.NewV7())
	go func() {
		<-asked
		_ = h.e.Interrupt(context.Background(), id, run)
	}()
	began := time.Now()
	if res := send(run); res.Outcome != executor.OutcomeInterrupted || time.Since(began) > 5*time.Second {
		t.Fatalf("stopped while it waits: %+v after %s", res, time.Since(began))
	}

	models.await = func(context.Context, string, string) bool {
		list := codexModels("gpt-test")
		list.Models[0].Input = []string{"text", "image"}
		models.set(list)
		return true
	}
	if res := send(uuid.Must(uuid.NewV7())); res.Outcome != executor.OutcomeCompleted || res.Text != "images=1" {
		t.Fatalf("once the list is there: %+v", res)
	}
}
