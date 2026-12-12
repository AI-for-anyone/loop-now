package conversation_test

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/conversation"
)

// A pass that runs longer than the margin still pushes the status of an Agent whose sleep ended after the previous
// pass started; an Agent whose sleep ended before that is left alone.
func TestSleepPassPushesSleepsEndedSincePreviousPass(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	ended := time.Now().Add(-30 * time.Second)
	if _, err := e.st.Pool.Exec(ctx, `INSERT INTO agent_sleeps(id,scope_key,scope_kind,mode,agent_id,session_epoch,source_run_id,action_id,body_hash,receipt,state,seconds,entered_at,wake_at,ended_at,end_reason,timer_run_id,revision)
		VALUES($1,'normal/'||$2,'normal','normal',$2,1,$3,$4,$5,'{}','cancelled',60,$6,$6,$6,'session_reopened',$7,1)`,
		uuid.New(), e.agent, uuid.New(), uuid.New(), make([]byte, 32), ended, uuid.New()); err != nil {
		t.Fatal(err)
	}
	pushed := func(after string, wait time.Duration) (bool, string) {
		t.Helper()
		deadline := time.Now().Add(wait)
		for {
			events, err := e.co.ReadOverview(ctx, after, 100, 50*time.Millisecond)
			if err != nil {
				t.Fatal(err)
			}
			for _, ev := range events {
				after = ev.ID
				var s apitypes.SseAgentStatus
				if ev.Type == apitypes.EventAgentStatus && json.Unmarshal(ev.Data, &s) == nil && s.Agent.AgentID == e.agent {
					return true, after
				}
			}
			if time.Now().After(deadline) {
				return false, after
			}
		}
	}
	last, err := e.co.OverviewLastID(ctx)
	if err != nil {
		t.Fatal(err)
	}
	// The previous pass started 5 s ago: the sleep ended before it and was handled then.
	conversation.SleepPass(e.svc, time.Now().Add(-5*time.Second), 100, nil)
	if got, after := pushed(last, 300*time.Millisecond); got {
		t.Fatal("the status of a sleep that ended before the previous pass was pushed again")
	} else {
		last = after
	}
	// The previous pass started 60 s ago and ran long: the sleep ended during it.
	before := time.Now()
	next := conversation.SleepPass(e.svc, time.Now().Add(-70*time.Second), 100, nil)
	if got, _ := pushed(last, 5*time.Second); !got {
		t.Fatal("the status of a sleep that ended during a slow pass was not pushed")
	}
	if next.Before(before.Add(-11*time.Second)) || next.After(time.Now().Add(-10*time.Second)) {
		t.Fatalf("the next pass starts from %v, want 10 s before this pass started (%v)", next, before)
	}
}
