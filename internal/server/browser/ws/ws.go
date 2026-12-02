// Package ws is the small part of WebSocket (RFC 6455) the browser bridge needs: the server side of one connection
// that exchanges text messages with Loop Now's Chrome extension, and a client for tests. Pings are answered, binary
// messages are read like text, extensions and subprotocols are not offered.
package ws

import (
	"bufio"
	"crypto/rand"
	"crypto/sha1"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

// Opcodes.
const (
	opContinuation = 0x0
	opText         = 0x1
	opBinary       = 0x2
	opClose        = 0x8
	opPing         = 0x9
	opPong         = 0xA
)

// magic is the GUID the accept key is made with (RFC 6455 section 1.3).
const magic = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

// ErrClosed is returned once a close frame was read or the connection was closed.
var ErrClosed = errors.New("ws: connection closed")

// ErrTooLarge is returned when a message is longer than the connection's limit; the connection is closed then.
var ErrTooLarge = errors.New("ws: message too large")

// Conn is one WebSocket connection. Read from one goroutine; WriteText may be called from any.
type Conn struct {
	nc     net.Conn
	br     *bufio.Reader
	client bool // this end masks what it sends
	max    int64

	wmu       sync.Mutex
	closeOnce sync.Once
}

// AcceptKey is the Sec-WebSocket-Accept value for a Sec-WebSocket-Key.
func AcceptKey(key string) string {
	h := sha1.Sum([]byte(key + magic))
	return base64.StdEncoding.EncodeToString(h[:])
}

// IsUpgrade reports whether r asks to become a WebSocket connection.
func IsUpgrade(r *http.Request) bool {
	return r.Method == http.MethodGet && headerHas(r.Header, "Connection", "upgrade") && headerHas(r.Header, "Upgrade", "websocket")
}

func headerHas(h http.Header, name, token string) bool {
	for _, v := range h.Values(name) {
		for _, part := range strings.Split(v, ",") {
			if strings.EqualFold(strings.TrimSpace(part), token) {
				return true
			}
		}
	}
	return false
}

// Upgrade answers a WebSocket handshake and takes over the connection. max is the longest message it reads. On an
// error the response has been written.
func Upgrade(w http.ResponseWriter, r *http.Request, max int64) (*Conn, error) {
	key := r.Header.Get("Sec-WebSocket-Key")
	if !IsUpgrade(r) || key == "" || r.Header.Get("Sec-WebSocket-Version") != "13" {
		w.Header().Set("Sec-WebSocket-Version", "13")
		http.Error(w, "A WebSocket handshake (version 13) is expected here.", http.StatusBadRequest)
		return nil, errors.New("ws: not a WebSocket handshake")
	}
	// Through http.ResponseController, so middleware that wraps the writer (and has Unwrap) does not hide the
	// connection.
	nc, rw, err := http.NewResponseController(w).Hijack()
	if err != nil {
		http.Error(w, "The connection cannot be taken over.", http.StatusInternalServerError)
		return nil, err
	}
	_ = nc.SetDeadline(time.Time{})
	resp := "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + AcceptKey(key) + "\r\n\r\n"
	if _, err := rw.WriteString(resp); err != nil {
		nc.Close()
		return nil, err
	}
	if err := rw.Flush(); err != nil {
		nc.Close()
		return nil, err
	}
	return &Conn{nc: nc, br: rw.Reader, max: max}, nil
}

// Dial opens a client connection to a ws:// address with extra request headers (such as Origin), for tests.
func Dial(rawURL string, header http.Header, max int64) (*Conn, error) {
	u, err := url.Parse(rawURL)
	if err != nil {
		return nil, err
	}
	if u.Scheme != "ws" {
		return nil, fmt.Errorf("ws: only ws:// addresses, not %q", u.Scheme)
	}
	nc, err := net.DialTimeout("tcp", u.Host, 10*time.Second)
	if err != nil {
		return nil, err
	}
	var raw [16]byte
	_, _ = rand.Read(raw[:])
	key := base64.StdEncoding.EncodeToString(raw[:])
	req, _ := http.NewRequest(http.MethodGet, "http://"+u.Host+u.RequestURI(), nil)
	for k, vs := range header {
		for _, v := range vs {
			req.Header.Add(k, v)
		}
	}
	req.Header.Set("Connection", "Upgrade")
	req.Header.Set("Upgrade", "websocket")
	req.Header.Set("Sec-WebSocket-Version", "13")
	req.Header.Set("Sec-WebSocket-Key", key)
	if err := req.Write(nc); err != nil {
		nc.Close()
		return nil, err
	}
	br := bufio.NewReader(nc)
	resp, err := http.ReadResponse(br, req)
	if err != nil {
		nc.Close()
		return nil, err
	}
	if resp.StatusCode != http.StatusSwitchingProtocols {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		nc.Close()
		return nil, &HandshakeError{Status: resp.StatusCode, Body: strings.TrimSpace(string(body))}
	}
	if resp.Header.Get("Sec-WebSocket-Accept") != AcceptKey(key) {
		nc.Close()
		return nil, errors.New("ws: wrong Sec-WebSocket-Accept")
	}
	return &Conn{nc: nc, br: br, client: true, max: max}, nil
}

// HandshakeError is a refused client handshake.
type HandshakeError struct {
	Status int
	Body   string
}

func (e *HandshakeError) Error() string {
	return fmt.Sprintf("ws: handshake refused with HTTP %d: %s", e.Status, e.Body)
}

// Read returns the next text or binary message; it answers pings and returns ErrClosed after a close frame.
func (c *Conn) Read() ([]byte, error) {
	var msg []byte
	started := false
	for {
		fin, op, payload, err := c.readFrame()
		if err != nil {
			return nil, err
		}
		switch op {
		case opPing:
			if err := c.writeFrame(opPong, payload); err != nil {
				return nil, err
			}
			continue
		case opPong:
			continue
		case opClose:
			c.closeOnce.Do(func() {
				_ = c.writeFrame(opClose, closePayload(payload))
				_ = c.nc.Close()
			})
			return nil, ErrClosed
		case opText, opBinary:
			if started {
				return nil, c.fail("a new message began before the last one ended")
			}
			started, msg = true, payload
		case opContinuation:
			if !started {
				return nil, c.fail("a continuation frame came without a message")
			}
			if c.max > 0 && int64(len(msg)+len(payload)) > c.max {
				c.Close()
				return nil, ErrTooLarge
			}
			msg = append(msg, payload...)
		default:
			return nil, c.fail(fmt.Sprintf("unknown opcode %d", op))
		}
		if fin {
			return msg, nil
		}
	}
}

// closePayload is the status code of a close frame to echo back.
func closePayload(p []byte) []byte {
	if len(p) >= 2 {
		return p[:2]
	}
	return nil
}

func (c *Conn) fail(why string) error {
	c.Close()
	return fmt.Errorf("ws: %s", why)
}

func (c *Conn) readFrame() (fin bool, op byte, payload []byte, err error) {
	var h [2]byte
	if _, err = io.ReadFull(c.br, h[:]); err != nil {
		return false, 0, nil, c.readErr(err)
	}
	fin, op = h[0]&0x80 != 0, h[0]&0x0F
	if h[0]&0x70 != 0 {
		return false, 0, nil, c.fail("reserved bits set")
	}
	masked := h[1]&0x80 != 0
	if masked == c.client {
		return false, 0, nil, c.fail("frame masking is the wrong way round")
	}
	n := int64(h[1] & 0x7F)
	switch n {
	case 126:
		var b [2]byte
		if _, err = io.ReadFull(c.br, b[:]); err != nil {
			return false, 0, nil, c.readErr(err)
		}
		n = int64(binary.BigEndian.Uint16(b[:]))
	case 127:
		var b [8]byte
		if _, err = io.ReadFull(c.br, b[:]); err != nil {
			return false, 0, nil, c.readErr(err)
		}
		n = int64(binary.BigEndian.Uint64(b[:]) & (1<<63 - 1))
	}
	if op >= opClose && (n > 125 || !fin) {
		return false, 0, nil, c.fail("bad control frame")
	}
	if c.max > 0 && n > c.max {
		c.Close()
		return false, 0, nil, ErrTooLarge
	}
	var mask [4]byte
	if masked {
		if _, err = io.ReadFull(c.br, mask[:]); err != nil {
			return false, 0, nil, c.readErr(err)
		}
	}
	payload = make([]byte, n)
	if _, err = io.ReadFull(c.br, payload); err != nil {
		return false, 0, nil, c.readErr(err)
	}
	if masked {
		for i := range payload {
			payload[i] ^= mask[i%4]
		}
	}
	return fin, op, payload, nil
}

func (c *Conn) readErr(err error) error {
	if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, net.ErrClosed) {
		return ErrClosed
	}
	return err
}

// WriteText sends one text message.
func (c *Conn) WriteText(b []byte) error { return c.writeFrame(opText, b) }

// Ping sends a ping (the other end answers with a pong, which Read skips).
func (c *Conn) Ping() error { return c.writeFrame(opPing, nil) }

func (c *Conn) writeFrame(op byte, payload []byte) error {
	c.wmu.Lock()
	defer c.wmu.Unlock()
	h := make([]byte, 0, 14)
	h = append(h, 0x80|op)
	maskBit := byte(0)
	if c.client {
		maskBit = 0x80
	}
	switch n := len(payload); {
	case n < 126:
		h = append(h, maskBit|byte(n))
	case n <= 0xFFFF:
		h = append(h, maskBit|126, byte(n>>8), byte(n))
	default:
		h = append(h, maskBit|127)
		h = binary.BigEndian.AppendUint64(h, uint64(n))
	}
	out := payload
	if c.client {
		var mask [4]byte
		_, _ = rand.Read(mask[:])
		h = append(h, mask[:]...)
		out = make([]byte, len(payload))
		for i := range payload {
			out[i] = payload[i] ^ mask[i%4]
		}
	}
	_ = c.nc.SetWriteDeadline(time.Now().Add(30 * time.Second))
	if _, err := c.nc.Write(append(h, out...)); err != nil {
		if errors.Is(err, net.ErrClosed) {
			return ErrClosed
		}
		return err
	}
	return nil
}

// Close sends a normal close frame (once) and closes the connection.
func (c *Conn) Close() error {
	c.closeOnce.Do(func() {
		_ = c.writeFrame(opClose, []byte{0x03, 0xE8})
		_ = c.nc.Close()
	})
	return nil
}
