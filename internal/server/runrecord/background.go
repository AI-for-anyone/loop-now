package runrecord

import (
	"context"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/store"
)

var _ executor.BackgroundObserver = (*Recorder)(nil)

// BackgroundTask implements executor.BackgroundObserver: it keeps the task's state on the run that started it, then
// calls BackgroundChanged.
func (r *Recorder) BackgroundTask(agentID uuid.UUID, t executor.BackgroundTask) {
	if err := r.KeepBackgroundTask(agentID, t); err != nil {
		r.Log.Warn("failed to keep the background task", "agentId", agentID, "runId", t.RunID, "taskId", t.ID, "err", err)
	}
}

// KeepBackgroundTask is BackgroundTask, with the error when the task's state could not be kept (BackgroundChanged is
// then not called).
func (r *Recorder) KeepBackgroundTask(agentID uuid.UUID, t executor.BackgroundTask) error {
	ctx, cancel := context.WithTimeout(context.Background(), writeTimeout)
	defer cancel()
	stored := StoredBackgroundTask(agentID, t)
	run := t.RunID
	stored.RunID = &run
	if err := r.Store.SaveBackgroundTask(ctx, stored); err != nil {
		return err
	}
	if r.BackgroundChanged != nil {
		r.BackgroundChanged(agentID, t.RunID)
	}
	return nil
}

// SettleUnfollowed ends the tasks among running (recorded as running) that no runtime process follows any more,
// as ex (the executor) says: their process went away without their end being recorded. They end at once with status
// (and stopReason, for stopped ones); stopRequested records the stop a person asked for. It returns the tasks still
// followed and those it ended. An executor that does not follow background tasks leaves them all.
func SettleUnfollowed(ctx context.Context, st *store.Store, ex any, running []store.BackgroundTask, status string, stopReason *string,
	stopRequested bool) (kept, ended []store.BackgroundTask, err error) {
	follower, ok := ex.(executor.BackgroundFollower)
	if !ok || len(running) == 0 {
		return running, nil, nil
	}
	followed := map[uuid.UUID]map[uuid.UUID]bool{}
	var lost []uuid.UUID
	for _, t := range running {
		if followed[t.AgentID] == nil {
			followed[t.AgentID] = follower.FollowedBackground(t.AgentID)
		}
		if followed[t.AgentID][t.Key] {
			kept = append(kept, t)
		} else {
			lost = append(lost, t.Key)
		}
	}
	if len(lost) == 0 {
		return kept, nil, nil
	}
	ended, err = st.EndRunningBackgroundTasks(ctx, lost, status, stopReason, stopRequested, time.Now().UTC())
	return kept, ended, err
}

// StoredBackgroundTask is the record of a task the executor reported for agentID (the executor's Agent); the caller says
// whether t.RunID is a run or a task turn.
func StoredBackgroundTask(agentID uuid.UUID, t executor.BackgroundTask) store.BackgroundTask {
	out := store.BackgroundTask{Key: t.Key, AgentID: agentID, NativeID: t.ID, Runtime: t.Runtime, Kind: t.Kind, Label: t.Label, StartedAt: t.StartedAt,
		Status: t.Status, EndedAt: t.EndedAt, ExitCode: t.ExitCode, StopRequestedAt: t.StopRequestedAt, Output: t.Output}
	if t.ToolCallID != "" {
		call := t.ToolCallID
		out.ToolCallID = &call
	}
	if t.StopReason != "" {
		reason := t.StopReason
		out.StopReason = &reason
	}
	return out
}

// backgroundEntries are the timeline entries of the background tasks a run started: each one's start and, once it
// ended, its end, at their own times. Each entry has a stable id (for paging task records).
func backgroundEntries(tasks []store.BackgroundTask) []taskNodeTimelineItem {
	var out []taskNodeTimelineItem
	for _, t := range tasks {
		out = append(out, taskNodeTimelineItem{id: t.Key, at: t.StartedAt, value: apitypes.TimelineBackgroundTaskStartedEntry{
			TimelineBase: base(apitypes.TimelineBackgroundStarted, t.StartedAt), TaskID: t.NativeID, Kind: t.Kind, Label: t.Label, ToolCallID: t.ToolCallID}})
		if t.EndedAt != nil {
			out = append(out, taskNodeTimelineItem{id: uuid.NewSHA1(t.Key, []byte("ended")), at: *t.EndedAt, value: apitypes.TimelineBackgroundTaskEndedEntry{
				TimelineBase: base(apitypes.TimelineBackgroundEnded, *t.EndedAt), TaskID: t.NativeID, Status: t.Status, ExitCode: t.ExitCode,
				StopReason: t.StopReason, Output: t.Output}})
		}
	}
	return out
}

// permissionEntries are the timeline entries of a run's permission requests, at the time each was asked, with how it
// ended.
func permissionEntries(requests []store.PermissionRequest) []taskNodeTimelineItem {
	out := make([]taskNodeTimelineItem, 0, len(requests))
	for _, r := range requests {
		out = append(out, taskNodeTimelineItem{id: r.ID, at: r.CreatedAt, value: apitypes.TimelinePermissionRequestEntry{
			TimelineBase: base(apitypes.TimelinePermissionRequest, r.CreatedAt), RequestID: r.ID, Kind: r.Kind, Title: r.Title, State: r.State,
			AnsweredAt: r.AnsweredAt, AnsweredVia: r.AnsweredVia, Reason: r.Reason, Manage: apitypes.ManageOut(r.Manage)}})
	}
	return out
}
