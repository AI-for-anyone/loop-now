package confirmation_test

import (
	"bufio"
	"encoding/json"
	"net"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/confirmation"
)

type clock struct{ t time.Time }

func (c *clock) now() time.Time { return c.t }

// channel starts Serve on one end of a socket pair and returns the app's end.
func channel(t *testing.T, s *confirmation.Service) (net.Conn, chan struct{}) {
	t.Helper()
	server, app := net.Pipe()
	done := make(chan struct{})
	go func() { s.Serve(server); close(done) }()
	t.Cleanup(func() { _ = app.Close(); <-done })
	deadline := time.Now().Add(5 * time.Second)
	for !s.Available() {
		if time.Now().After(deadline) {
			t.Fatal("the channel did not open")
		}
		time.Sleep(5 * time.Millisecond)
	}
	return app, done
}

func ask(t *testing.T, app net.Conn, req map[string]any) map[string]any {
	t.Helper()
	b, _ := json.Marshal(req)
	go func() { _, _ = app.Write(append(b, '\n')) }()
	line, err := bufio.NewReader(app).ReadBytes('\n')
	if err != nil {
		t.Fatal(err)
	}
	var out map[string]any
	if err := json.Unmarshal(line, &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestNoChannelNoConfirmations(t *testing.T) {
	var s confirmation.Service
	if s.Available() || s.Take("anything", confirmation.EnableTerminal, uuid.Nil) {
		t.Fatal("without the app nothing is confirmed")
	}
	var nilService *confirmation.Service
	if nilService.Available() || nilService.Take("x", confirmation.EnableTerminal, uuid.Nil) {
		t.Fatal("nil takes nothing")
	}
}

func TestAConfirmationIsUsedOnceForItsOwnChange(t *testing.T) {
	c := &clock{t: time.Now()}
	s := &confirmation.Service{Now: c.now}
	app, _ := channel(t, s)

	got := ask(t, app, map[string]any{"id": 1, "type": "confirmation", "action": "enable_terminal"})
	token, _ := got["confirmation"].(string)
	if got["id"] != float64(1) || len(token) < 40 || got["expiresAt"] == nil {
		t.Fatalf("answer: %v", got)
	}
	if s.Take(token, confirmation.AllowDeviceTerminal, uuid.New()) {
		t.Fatal("a confirmation for another change")
	}
	// The wrong use spent it.
	if s.Take(token, confirmation.EnableTerminal, uuid.Nil) {
		t.Fatal("used up by the wrong try")
	}

	got = ask(t, app, map[string]any{"id": "b", "type": "confirmation", "action": "enable_terminal"})
	token = got["confirmation"].(string)
	if !s.Take(token, confirmation.EnableTerminal, uuid.Nil) {
		t.Fatal("the right change")
	}
	if s.Take(token, confirmation.EnableTerminal, uuid.Nil) {
		t.Fatal("twice")
	}

	device := uuid.New()
	got = ask(t, app, map[string]any{"id": 3, "type": "confirmation", "action": "allow_device_terminal", "deviceId": device})
	token = got["confirmation"].(string)
	if s.Take(token, confirmation.AllowDeviceTerminal, uuid.New()) {
		t.Fatal("another device")
	}
	got = ask(t, app, map[string]any{"id": 4, "type": "confirmation", "action": "allow_device_terminal", "deviceId": device})
	token = got["confirmation"].(string)
	c.t = c.t.Add(confirmation.TTL + time.Second)
	if s.Take(token, confirmation.AllowDeviceTerminal, device) {
		t.Fatal("expired")
	}
	got = ask(t, app, map[string]any{"id": 5, "type": "confirmation", "action": "allow_device_terminal", "deviceId": device})
	if !s.Take(got["confirmation"].(string), confirmation.AllowDeviceTerminal, device) {
		t.Fatal("this device, in time")
	}
}

func TestBadRequestsOnTheChannel(t *testing.T) {
	s := &confirmation.Service{}
	app, _ := channel(t, s)
	for _, req := range []map[string]any{
		{"id": 1, "type": "other", "action": "enable_terminal"},
		{"id": 2, "type": "confirmation", "action": "delete_everything"},
		{"id": 3, "type": "confirmation", "action": "enable_terminal", "deviceId": uuid.New()},
		{"id": 4, "type": "confirmation", "action": "allow_device_terminal"},
	} {
		if got := ask(t, app, req); got["error"] == nil || got["confirmation"] != nil {
			t.Errorf("%v: %v", req, got)
		}
	}
}

func TestClosingTheChannelEndsConfirmations(t *testing.T) {
	s := &confirmation.Service{}
	app, done := channel(t, s)
	got := ask(t, app, map[string]any{"id": 1, "type": "confirmation", "action": "enable_terminal"})
	_ = app.Close()
	<-done
	if s.Available() || s.Take(got["confirmation"].(string), confirmation.EnableTerminal, uuid.Nil) {
		t.Fatal("the app's confirmations end with its channel")
	}
}
