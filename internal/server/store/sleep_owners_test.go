package store_test

import (
	"testing"
	"time"

	"github.com/google/uuid"
	"loop-now/internal/server/auth"
	"loop-now/internal/server/sleepmodel"
	"loop-now/internal/server/store"
)

// The sleep scheduler kicks the owner of a sleep while it is requested or sleeping, while its wake run is queued, and
// for a short while after it ends; an owner whose sleeps ended long ago is not kicked again.
func TestSleepOwnersToKickFollowsTheSleep(t *testing.T) {
	e := newRecEnv(t)
	ctx := e.ctx
	recent, later := time.Now().Add(-time.Minute), time.Now().Add(time.Hour)
	owned := func(since time.Time) bool {
		t.Helper()
		owners, err := e.s.SleepOwnersToKick(ctx, since)
		if err != nil {
			t.Fatal(err)
		}
		for _, o := range owners {
			if o.AgentID == e.agent && o.TaskID == nil {
				return true
			}
		}
		return false
	}
	if owned(recent) {
		t.Fatal("an Agent that never slept is kicked")
	}
	r := e.send(true, "")
	if err := e.s.SetRunRunning(ctx, r.ID, 1); err != nil {
		t.Fatal(err)
	}
	receipt, err := e.s.RequestSleep(ctx, auth.Principal{Kind: auth.KindAgent, ID: e.agent}, sleepmodel.Input{ActionID: uuid.New(), RunID: r.ID, Seconds: 120}, 1000)
	if err != nil {
		t.Fatal(err)
	}
	if !owned(later) {
		t.Fatal("a requested sleep's owner is not kicked")
	}
	if err = e.s.RecordSessionFile(ctx, e.agent, "offline-session.jsonl"); err != nil {
		t.Fatal(err)
	}
	if _, _, _, err = e.s.FinishRun(ctx, r.ID, store.RunEnd{Status: "completed"}); err != nil {
		t.Fatal(err)
	}
	if !owned(later) {
		t.Fatal("a sleeping owner is not kicked")
	}
	if _, err = e.s.Pool.Exec(ctx, `UPDATE agent_sleeps SET wake_at=now()-1000000 WHERE id=$1`, receipt.Sleep.ID); err != nil {
		t.Fatal(err)
	}
	if err = e.s.ReconcileSleeps(ctx, 100); err != nil {
		t.Fatal(err)
	}
	queued, err := e.s.QueuedRuns(ctx, e.agent)
	if err != nil || len(queued) != 1 || queued[0].Origin != "sleep_wake" {
		t.Fatal(queued, err)
	}
	if !owned(later) {
		t.Fatal("the owner of a queued wake run is not kicked")
	}
	if _, started, err := e.s.StartQueuedRun(ctx, queued[0].ID, uuid.New()); err != nil || !started {
		t.Fatal("wake run did not start", err)
	}
	if !owned(recent) {
		t.Fatal("the owner of a sleep that just ended is not kicked")
	}
	if owned(later) {
		t.Fatal("the owner of a sleep that ended long ago is still kicked")
	}
}
