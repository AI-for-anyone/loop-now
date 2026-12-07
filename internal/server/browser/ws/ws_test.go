package ws_test

import (
	"bytes"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"loop-now/internal/server/browser/ws"
)

// echoServer answers each message with "echo:" and the message, until the connection closes.
func echoServer(t *testing.T, max int64) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := ws.Upgrade(w, r, max)
		if err != nil {
			return
		}
		defer c.Close()
		for {
			msg, err := c.Read()
			if err != nil {
				return
			}
			if err := c.WriteText(append([]byte("echo:"), msg...)); err != nil {
				return
			}
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

func wsURL(srv *httptest.Server) string {
	return "ws" + strings.TrimPrefix(srv.URL, "http") + "/connect"
}

func TestAcceptKeyMatchesTheRFCExample(t *testing.T) {
	if got := ws.AcceptKey("dGhlIHNhbXBsZSBub25jZQ=="); got != "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=" {
		t.Fatalf("AcceptKey = %q", got)
	}
}

func TestMessagesOfEverySizeGoBothWays(t *testing.T) {
	srv := echoServer(t, 1<<20)
	c, err := ws.Dial(wsURL(srv), http.Header{"Origin": {"chrome-extension://abc"}}, 1<<21)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	for _, n := range []int{0, 1, 125, 126, 65535, 65536, 300000} {
		msg := bytes.Repeat([]byte{'x'}, n)
		if err := c.WriteText(msg); err != nil {
			t.Fatalf("write %d: %v", n, err)
		}
		got, err := c.Read()
		if err != nil {
			t.Fatalf("read %d: %v", n, err)
		}
		if !bytes.Equal(got, append([]byte("echo:"), msg...)) {
			t.Fatalf("message of %d bytes came back as %d bytes", n, len(got))
		}
	}
	if err := c.Ping(); err != nil {
		t.Fatal(err)
	}
	if err := c.WriteText([]byte("after ping")); err != nil {
		t.Fatal(err)
	}
	if got, err := c.Read(); err != nil || string(got) != "echo:after ping" {
		t.Fatalf("after a ping: %q, %v", got, err)
	}
}

func TestAMessageOverTheLimitClosesTheConnection(t *testing.T) {
	srv := echoServer(t, 1000)
	c, err := ws.Dial(wsURL(srv), nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	if err := c.WriteText(bytes.Repeat([]byte{'y'}, 1001)); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { _, err := c.Read(); done <- err }()
	select {
	case err := <-done:
		if !errors.Is(err, ws.ErrClosed) {
			t.Fatalf("read after a too large message: %v, want the connection closed", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the server kept a connection that sent a message over the limit")
	}
}

func TestClosingEndsTheOtherSidesRead(t *testing.T) {
	read := make(chan error, 1)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := ws.Upgrade(w, r, 1000)
		if err != nil {
			return
		}
		_, err = c.Read()
		read <- err
	}))
	defer srv.Close()
	c, err := ws.Dial(wsURL(srv), nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	c.Close()
	select {
	case err := <-read:
		if !errors.Is(err, ws.ErrClosed) {
			t.Fatalf("server read after the client closed: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the server never saw the close")
	}
}

func TestAPlainRequestIsRefused(t *testing.T) {
	srv := echoServer(t, 1000)
	resp, err := http.Get(srv.URL + "/connect")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("plain GET: HTTP %d, want 400", resp.StatusCode)
	}
}

// TestBinaryMessagesAndCloseCodes: binary and text messages keep their kind both ways, a close code and reason reach
// the other end, and an idle read times out.
func TestBinaryMessagesAndCloseCodes(t *testing.T) {
	server := make(chan *ws.Conn, 1)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := ws.Upgrade(w, r, 1<<20)
		if err != nil {
			return
		}
		server <- c
	}))
	defer srv.Close()
	client, err := ws.Dial("ws"+strings.TrimPrefix(srv.URL, "http"), nil, 1<<20)
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	s := <-server
	if err := client.WriteBinary([]byte{0, 0xff, 'a'}); err != nil {
		t.Fatal(err)
	}
	if err := client.WriteText([]byte(`{"type":"resize"}`)); err != nil {
		t.Fatal(err)
	}
	if bin, b, err := s.ReadMessage(); err != nil || !bin || string(b) != "\x00\xffa" {
		t.Fatalf("binary: %v %q %v", bin, b, err)
	}
	if bin, b, err := s.ReadMessage(); err != nil || bin || string(b) != `{"type":"resize"}` {
		t.Fatalf("text: %v %q %v", bin, b, err)
	}
	if err := s.WriteBinary([]byte("out")); err != nil {
		t.Fatal(err)
	}
	if bin, b, err := client.ReadMessage(); err != nil || !bin || string(b) != "out" {
		t.Fatalf("binary to the client: %v %q %v", bin, b, err)
	}
	_ = s.CloseWith(4001, "too slow")
	_, _, err = client.ReadMessage()
	var ce *ws.CloseError
	if !errors.As(err, &ce) || ce.Code != 4001 || ce.Reason != "too slow" || !errors.Is(err, ws.ErrClosed) {
		t.Fatalf("close code: %v", err)
	}

	client2, err := ws.Dial("ws"+strings.TrimPrefix(srv.URL, "http"), nil, 1<<20)
	if err != nil {
		t.Fatal(err)
	}
	defer client2.Close()
	s2 := <-server
	s2.SetIdleTimeout(100 * time.Millisecond)
	start := time.Now()
	if _, _, err := s2.ReadMessage(); err == nil || time.Since(start) > 5*time.Second {
		t.Fatalf("an idle read times out: %v", err)
	}
}
