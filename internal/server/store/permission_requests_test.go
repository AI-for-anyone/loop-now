package store_test

import (
	"testing"

	"loop-now/internal/server/executor"
	"loop-now/internal/server/store"
)

func TestDirectPermissionAnswerMarksQuestionReadOnce(t *testing.T) {
	e := newRecEnv(t)
	run := e.send(true, "")
	for _, alreadyRead := range []bool{false, true} {
		r := e.permission(store.PermissionRequest{AgentID: e.agent, RunID: &run.ID, Kind: "command", Title: "Run make"})
		id := e.question(e.agent, r.Title, &run.ID)
		mustExec(t, e.s, `UPDATE permission_requests SET question_message_id = $2 WHERE id = $1`, r.ID, id)
		if alreadyRead {
			mustExec(t, e.s, `UPDATE inbox_messages SET read_at = created_at WHERE id = $1`, id)
		}
		// The question was linked after the caller fetched the request.
		answered, err := e.s.AnswerPermissionRequest(e.ctx, r.ID, store.PermissionReply{Approve: true, Via: executor.AnsweredThisComputer})
		if err != nil {
			t.Fatal(err)
		}
		m, err := e.s.GetInboxMessage(e.ctx, id, 100)
		if err != nil {
			t.Fatal(err)
		}
		want := answered.AnsweredAt
		if alreadyRead {
			want = &m.CreatedAt
		}
		if m.ReadAt == nil || !m.ReadAt.Equal(*want) {
			t.Errorf("already read=%v: read at %v, want %v", alreadyRead, m.ReadAt, want)
		}
	}
}
