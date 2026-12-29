package codexapp

import (
	"context"
	"encoding/json"
	"sync"
	"testing"
	"time"

	"loop-now/internal/server/executor/local/runturn"
)

// scriptedCodex is a Codex the test plays, with no process: each message the client writes goes to on inside the
// client's write, and what on sends back is read (as the reader goroutine would) before that write returns. That is
// Codex answering before the goroutine that sent the request goes on, as on a busy machine.
type scriptedCodex struct {
	t  *testing.T
	c  *Client
	mu sync.Mutex
	on func(method string, id int64, params map[string]any)
}

func newScriptedCodex(t *testing.T) *scriptedCodex {
	s := &scriptedCodex{t: t}
	s.c = &Client{o: Options{GoalGrace: 10 * time.Second}, stdin: s, stderr: &ring{limit: stderrLimit}, pending: map[int64]*call{},
		done: make(chan struct{}), background: map[string]*bgCommand{}}
	return s
}

func (s *scriptedCodex) Write(p []byte) (int, error) {
	var m struct {
		ID     *int64         `json:"id"`
		Method string         `json:"method"`
		Params map[string]any `json:"params"`
	}
	if err := json.Unmarshal(p, &m); err != nil {
		s.t.Errorf("the client wrote %q: %v", p, err)
		return len(p), nil
	}
	if m.ID != nil && m.Method != "" {
		s.mu.Lock()
		on := s.on
		s.mu.Unlock()
		if on != nil {
			on(m.Method, *m.ID, m.Params)
		}
	}
	return len(p), nil
}

func (s *scriptedCodex) Close() error { return nil }

// send has the client read msg as Codex's.
func (s *scriptedCodex) send(msg map[string]any) {
	msg["jsonrpc"] = "2.0"
	b, err := json.Marshal(msg)
	if err != nil {
		s.t.Fatal(err)
	}
	s.c.handle(b)
}

func (s *scriptedCodex) reply(id int64, result any) {
	s.send(map[string]any{"id": id, "result": result})
}

func (s *scriptedCodex) notify(method string, params map[string]any) {
	params["threadId"] = "th"
	s.send(map[string]any{"method": method, "params": params})
}

func (s *scriptedCodex) turnStarted(id string) {
	s.notify("turn/started", map[string]any{"turn": map[string]any{"id": id, "status": "inProgress"}})
}

func (s *scriptedCodex) turnCompleted(id, status string) {
	s.notify("turn/completed", map[string]any{"turn": map[string]any{"id": id, "status": status}})
}

func (s *scriptedCodex) delta(turnID, itemID, text string) {
	s.notify("item/agentMessage/delta", map[string]any{"turnId": turnID, "itemId": itemID, "delta": text})
}

func (s *scriptedCodex) goalUpdated(status string) {
	s.notify("thread/goal/updated", map[string]any{"goal": map[string]any{"objective": "tidy up", "status": status}})
}

func (s *scriptedCodex) runGoal() chan runturn.Result {
	results := make(chan runturn.Result, 1)
	go func() {
		r, err := s.c.RunGoal(context.Background(), "th", "tidy up", nil)
		if err != nil {
			s.t.Errorf("RunGoal: %v", err)
		}
		results <- r
	}()
	return results
}

func waitResult(t *testing.T, results chan runturn.Result) runturn.Result {
	t.Helper()
	select {
	case r := <-results:
		return r
	case <-time.After(10 * time.Second):
		t.Fatal("the goal's reply did not end")
		return runturn.Result{}
	}
}

// Codex answers setting a goal before the turns it then runs for it: a turn that starts and completes before the client
// has gone on from sending the request is the goal's, and the reply follows the goal to its next turn.
func TestGoalTurnsRightAfterTheAnswer(t *testing.T) {
	s := newScriptedCodex(t)
	firstTurn := make(chan struct{})
	s.on = func(method string, id int64, params map[string]any) {
		if method == "thread/goal/set" && params["objective"] == "tidy up" {
			s.reply(id, map[string]any{"goal": map[string]any{"objective": "tidy up", "status": "active"}})
			s.goalUpdated("active")
			s.turnStarted("t1")
			s.delta("t1", "m1", "one")
			s.turnCompleted("t1", "completed")
			close(firstTurn)
		}
	}
	results := s.runGoal()
	<-firstTurn
	s.turnStarted("t2")
	s.delta("t2", "m2", "two")
	s.goalUpdated("complete")
	s.turnCompleted("t2", "completed")
	if r := waitResult(t, results); r.Outcome != runturn.OutcomeCompleted || r.Text != "one\n\ntwo" {
		t.Fatalf("goal: %+v", r)
	}
}

// A stop pauses the goal even when Codex ends the interrupted turn before the client has gone on from sending the
// interrupt: Codex leaves an interrupted goal active.
func TestGoalStopPausesWhenTheTurnEndsFirst(t *testing.T) {
	s := newScriptedCodex(t)
	running := make(chan struct{})
	paused := make(chan struct{}, 1)
	s.on = func(method string, id int64, params map[string]any) {
		switch {
		case method == "thread/goal/set" && params["objective"] == "tidy up":
			s.reply(id, map[string]any{"goal": map[string]any{"objective": "tidy up", "status": "active"}})
			s.goalUpdated("active")
			s.turnStarted("t1")
			s.delta("t1", "m1", ".")
			close(running)
		case method == "turn/interrupt":
			s.reply(id, map[string]any{})
			s.turnCompleted("t1", "interrupted")
		case method == "thread/goal/set" && params["status"] == "paused":
			paused <- struct{}{}
			s.reply(id, map[string]any{"goal": map[string]any{"objective": "tidy up", "status": "paused"}})
			s.goalUpdated("paused")
		}
	}
	results := s.runGoal()
	<-running
	if err := s.c.Interrupt(); err != nil {
		t.Fatal(err)
	}
	if r := waitResult(t, results); r.Outcome != runturn.OutcomeAborted || r.Text != "." {
		t.Fatalf("stopped goal: %+v", r)
	}
	select {
	case <-paused:
	default:
		t.Fatal("the stopped goal was not paused")
	}
}

// A stop between the goal's turns (Codex left it active and has not started the next one) ends the reply as stopped,
// whichever comes first: Codex's answer to the pause, or its notice that the goal is paused.
func TestGoalStopBetweenTurns(t *testing.T) {
	s := newScriptedCodex(t)
	idle := make(chan struct{})
	paused := make(chan struct{}, 1)
	s.on = func(method string, id int64, params map[string]any) {
		switch {
		case method == "thread/goal/set" && params["objective"] == "tidy up":
			s.reply(id, map[string]any{"goal": map[string]any{"objective": "tidy up", "status": "active"}})
			s.goalUpdated("active")
			s.turnStarted("t1")
			s.delta("t1", "m1", "one")
			s.turnCompleted("t1", "completed")
			close(idle)
		case method == "thread/goal/set" && params["status"] == "paused":
			paused <- struct{}{}
			s.reply(id, map[string]any{"goal": map[string]any{"objective": "tidy up", "status": "paused"}})
			s.goalUpdated("paused")
		}
	}
	results := s.runGoal()
	<-idle
	if err := s.c.Interrupt(); err != nil {
		t.Fatal(err)
	}
	if r := waitResult(t, results); r.Outcome != runturn.OutcomeAborted || r.Text != "one" {
		t.Fatalf("stopped between the goal's turns: %+v", r)
	}
	select {
	case <-paused:
	default:
		t.Fatal("the stopped goal was not paused")
	}
}

// An answer that comes after the client stopped waiting for the turn (its context ended) changes nothing: the goal is
// not followed, and not paused when Codex starts no turn for it.
func TestGoalAnswerAfterTheWaitEnded(t *testing.T) {
	s := newScriptedCodex(t)
	s.c.o.GoalGrace = 20 * time.Millisecond
	sent := make(chan int64, 1)
	paused := make(chan struct{}, 1)
	s.on = func(method string, id int64, params map[string]any) {
		switch {
		case method == "thread/goal/set" && params["objective"] == "tidy up":
			sent <- id
		case method == "thread/goal/set":
			paused <- struct{}{}
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	errs := make(chan error, 1)
	go func() {
		_, err := s.c.RunGoal(ctx, "th", "tidy up", nil)
		errs <- err
	}()
	id := <-sent
	cancel()
	if err := <-errs; err != context.Canceled {
		t.Fatalf("RunGoal: %v", err)
	}
	s.reply(id, map[string]any{"goal": map[string]any{"objective": "tidy up", "status": "active"}})
	select {
	case <-paused:
		t.Fatal("the goal of a turn nobody waits for was paused")
	case <-time.After(300 * time.Millisecond):
	}
}

// When the reply of a stopped goal has ended, the goal is paused: Codex may end the turn before the client has gone on
// from sending the interrupt, and what the client sends next, for the message that follows, must find it paused.
func TestGoalStoppedIsPausedWhenItsReplyEnds(t *testing.T) {
	s := newScriptedCodex(t)
	running, ended := make(chan struct{}), make(chan struct{})
	var results chan runturn.Result
	var result runturn.Result
	status, atEnd := "", ""
	s.on = func(method string, id int64, params map[string]any) {
		switch {
		case method == "thread/goal/set" && params["objective"] == "tidy up":
			status = "active"
			s.reply(id, map[string]any{"goal": map[string]any{"objective": "tidy up", "status": "active"}})
			s.goalUpdated("active")
			s.turnStarted("t1")
			s.delta("t1", "m1", ".")
			close(running)
		case method == "turn/interrupt":
			s.reply(id, map[string]any{})
			s.turnCompleted("t1", "interrupted")
			result = waitResult(t, results)
			atEnd = status
			close(ended)
		case method == "thread/goal/set" && params["status"] == "paused":
			status = "paused"
			s.reply(id, map[string]any{"goal": map[string]any{"objective": "tidy up", "status": "paused"}})
			s.goalUpdated("paused")
		}
	}
	results = s.runGoal()
	<-running
	if err := s.c.Interrupt(); err != nil {
		t.Fatal(err)
	}
	<-ended
	if result.Outcome != runturn.OutcomeAborted || result.Text != "." || atEnd != "paused" {
		t.Fatalf("stopped goal: %+v, the goal is %s", result, atEnd)
	}
}

// A turn that ends by itself just as the person stops the goal: the reply ends as stopped, and not before Codex has
// paused the goal. The turn Codex starts for the goal in that moment is stopped as one of its own.
func TestGoalTurnEndsByItselfAsItIsStopped(t *testing.T) {
	s := newScriptedCodex(t)
	running := make(chan struct{})
	pause := make(chan int64, 1)
	interrupted := make(chan any, 4)
	s.on = func(method string, id int64, params map[string]any) {
		switch {
		case method == "thread/goal/set" && params["objective"] == "tidy up":
			s.reply(id, map[string]any{"goal": map[string]any{"objective": "tidy up", "status": "active"}})
			s.turnStarted("t1")
			s.delta("t1", "m1", "one")
			close(running)
		case method == "thread/goal/set" && len(pause) == 0:
			s.turnCompleted("t1", "completed")
			pause <- id
		case method == "turn/interrupt":
			interrupted <- params["turnId"]
		}
	}
	results := s.runGoal()
	<-running
	if err := s.c.Interrupt(); err != nil {
		t.Fatal(err)
	}
	s.turnStarted("t2")
	s.delta("t2", "m2", "two")
	select {
	case r := <-results:
		t.Fatalf("the reply ended before the goal was paused: %+v", r)
	case <-time.After(50 * time.Millisecond):
	}
	s.reply(<-pause, map[string]any{"goal": map[string]any{"objective": "tidy up", "status": "paused"}})
	s.goalUpdated("paused")
	if r := waitResult(t, results); r.Outcome != runturn.OutcomeAborted || r.Text != "one" {
		t.Fatalf("stopped goal: %+v", r)
	}
	if len(interrupted) != 1 || <-interrupted != "t2" || !s.c.isOwnTurn("t2") {
		t.Fatal("the turn Codex started for the goal was not stopped as its own")
	}
}

// When Codex exits before it has answered the pause, the reply ends all the same.
func TestGoalStopWhenCodexExits(t *testing.T) {
	for name, over := range map[string]bool{"while its turn runs": false, "after its turn": true} {
		t.Run(name, func(t *testing.T) {
			s := newScriptedCodex(t)
			running := make(chan struct{})
			s.on = func(method string, id int64, params map[string]any) {
				if method == "thread/goal/set" && params["objective"] == "tidy up" {
					s.reply(id, map[string]any{"goal": map[string]any{"objective": "tidy up", "status": "active"}})
					s.turnStarted("t1")
					close(running)
				}
				if method == "turn/interrupt" && over {
					s.turnCompleted("t1", "interrupted")
				}
			}
			results := s.runGoal()
			<-running
			if err := s.c.Interrupt(); err != nil {
				t.Fatal(err)
			}
			want := runturn.OutcomeFailed
			if over {
				want = runturn.OutcomeAborted
			}
			s.c.shutdown(nil)
			if r := waitResult(t, results); r.Outcome != want {
				t.Fatalf("stopped goal: %+v, want %s", r, want)
			}
		})
	}
}
