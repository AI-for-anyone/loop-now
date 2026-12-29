package tasks

import (
	"context"
	"errors"
	"time"

	"loop-now/internal/server/coord"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/store"

	"github.com/google/uuid"
)

func (s *Service) executeTurn(ctx context.Context, turn store.TaskTurn, sink executor.Sink) (result executor.Result, err error) {
	valid, guardErr := s.Store.GuardTaskConsoleDispatch(ctx, turn)
	if guardErr != nil {
		return executor.Result{}, guardErr
	}
	if !valid {
		return executor.Result{Outcome: executor.OutcomeInterrupted, ErrorCode: "task_conflict", ErrorMessage: "The original node or its run conditions have changed. This message was not run."}, nil
	}
	inst, e := s.Store.TaskInstance(ctx, turn.RuntimeID)
	if e != nil {
		return executor.Result{}, e
	}

	if s.Log != nil {
		log := s.Log.With("agentId", inst.AgentID, "runtimeId", turn.RuntimeID, "taskId", turn.TaskID, "nodeRunId", taskNodeRef(turn.NodeRunID), "runId", turn.ID, "instanceId", s.Store.InstanceID, "inboxMessageId", turn.TriggerInboxID, "requestId", turn.RequestID)
		begin := time.Now()
		queuedMs := int64(0)
		if turn.StartedAt != nil {
			begin = *turn.StartedAt
			queuedMs = turn.StartedAt.Sub(turn.QueuedAt).Milliseconds()
		}
		whenBusy := "queue"
		if turn.Priority == 0 {
			whenBusy = "interrupt"
		}
		log.Info("task reply started", "whenBusy", whenBusy, "queuedMs", queuedMs)
		defer func() {
			durationMs := time.Since(begin).Milliseconds()
			timeout := s.Options.RecordTimeout
			if timeout <= 0 {
				timeout = 5 * time.Second
			}
			recordCtx, cancel := context.WithTimeout(context.Background(), timeout)
			defer cancel()
			var input, output, read, write int64
			e := s.Store.Pool.QueryRow(recordCtx, `SELECT coalesce(sum(input),0),coalesce(sum(output),0),coalesce(sum(cache_read),0),coalesce(sum(cache_write),0) FROM usage_records WHERE task_turn_id=$1`, turn.ID).Scan(&input, &output, &read, &write)
			outcome, code := result.Outcome, result.ErrorCode
			if err != nil {
				outcome = "failed"
				code = executor.ErrInternal
			}
			if ctx.Err() != nil {
				outcome = "interrupted"
			}
			endReason := ""
			if outcome == "interrupted" {
				endReason = "user_interrupt"
				if ctx.Err() != nil {
					endReason = "server_shutdown"
					if r, e := s.Store.GetTask(recordCtx, turn.TaskID); e == nil {
						if r.View.Task.Status == "cancelled" {
							endReason = "task_cancelled"
						}
						if r.View.Task.Status == "completed" {
							endReason = "task_completed"
						}
					}
				}
			}
			attrs := []any{"outcome", outcome, "status", outcome, "endReason", endReason, "durationMs", durationMs, "errorCode", code}
			if e != nil {
				log.Warn("failed to sum up task reply usage", "error", e)
			}
			if e == nil {
				attrs = append(attrs, "input", input, "output", output, "cacheRead", read, "cacheWrite", write, "total", input+output+read+write, "tokens", input+output+read+write)
			}
			log.Info("task reply ended", attrs...)
		}()
	}

	images, imageNote, imageErr := s.Store.TaskTurnImageInput(ctx, turn)
	if imageErr != nil {
		return executor.Result{}, imageErr
	}
	if imageNote != "" {
		turn.Text += "\n" + imageNote
	}
	note, saw := s.shownDrawing(ctx, turn, inst.AgentID)
	if note != "" {
		turn.Text += "\n" + note
	}
	defer func() {
		if err == nil && result.Outcome != executor.OutcomeFailed {
			saw()
		}
	}()
	if s.Coord == nil {
		return s.Executor.Execute(ctx, executor.Request{Images: images, AgentID: turn.RuntimeID, RunID: turn.ID, Message: executor.RunIDLine(turn.ID) + taskWakeText(turn), Origin: turn.Origin, MessageID: turnTrigger(turn)}, sink)
	}
	owner := coord.LockValue(turn.ID.String(), s.Options.InstanceID.String())
	key := turn.RuntimeID.String()
	ok, e := s.Coord.Hold(ctx, key, owner)
	if e != nil || !ok {
		return executor.Result{}, errors.New("the task instance busy lock is not available")
	}
	child, cancel := context.WithCancel(ctx)
	defer cancel()
	commands, e := s.Coord.SubscribeInterrupts(child, key)
	if e != nil {
		return executor.Result{}, e
	}
	done := make(chan struct{})
	defer func() {
		cancel()
		<-done
		release, stop := context.WithTimeout(context.Background(), s.Options.RecordTimeout)
		defer stop()
		_, _ = s.Coord.Release(release, key, owner)
	}()
	go func() {
		defer close(done)
		ticker := time.NewTicker(s.Options.abortPollInterval())
		defer ticker.Stop()
		for {
			select {
			case <-child.Done():
				return
			case id, ok := <-commands:
				if !ok {
					commands = nil
					continue
				}
				if id == turn.ID.String() {
					_ = s.Executor.Interrupt(child, turn.RuntimeID, turn.ID)
				}
			case <-ticker.C:
				var aborting bool
				if e := s.Store.Pool.QueryRow(child, `SELECT status='aborting' FROM task_turns WHERE id=$1`, turn.ID).Scan(&aborting); e == nil && aborting {
					_ = s.Executor.Interrupt(child, turn.RuntimeID, turn.ID)
				}
			}
		}
	}()
	return s.Executor.Execute(child, executor.Request{Images: images, AgentID: turn.RuntimeID, RunID: turn.ID, Message: executor.RunIDLine(turn.ID) + taskWakeText(turn), Origin: turn.Origin, MessageID: turnTrigger(turn)}, sink)
}

func taskWakeText(turn store.TaskTurn) string {
	if turn.WakeSleepID != nil && turn.Origin != "sleep_wake" {
		return "Platform notice: your sleep was ended by new work.\n" + turn.Text
	}
	return turn.Text
}

// turnTrigger is the message that triggered this turn: the Inbox message for an Inbox reminder, otherwise the turn's
// user message.
func turnTrigger(turn store.TaskTurn) uuid.UUID {
	if turn.TriggerInboxID != nil {
		return *turn.TriggerInboxID
	}
	return turn.UserMessageID
}
