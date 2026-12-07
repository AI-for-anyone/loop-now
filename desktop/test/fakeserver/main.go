// A fake server for the desktop shell tests: like loop-server it listens on LOOP_NOW_LISTEN_ADDR, writes
// {url,pid,version} atomically to LOOP_NOW_READY_FILE, answers GET /healthz, and on Interrupt / SIGTERM removes the
// ready file and exits. It has no business logic at all.
// The desktop shell's unit tests (src/server.test.ts) build it with go build and start it; the Windows NSIS packaging
// on CI also uses it as loop-server.exe.
//
//	LOOP_NOW_FAKE_EXIT_CODE=<n>             do not listen after starting; exit with n right away (the failure path
//	                                        of exiting before ready, for tests).
//	LOOP_NOW_STOP_ON_STDIN_CLOSE=1          like the real server: read stdin and stop gracefully on EOF (on Windows
//	                                        the shell stops it this way).
//	LOOP_NOW_EXTERNAL_LISTEN_ADDR=<address> like the real server, also listen on an external port (no TLS here, it
//	                                        only holds the port); the ready file gets an extra externalUrl
//	                                        (https://<actual address>); the directory named by
//	                                        LOOP_NOW_EXTERNAL_TLS_SELF_SIGNED is created with a placeholder cert.pem.
//	LOOP_NOW_DESKTOP_CHANNEL=<fd>           like the real server, take the app's channel on that inherited file
//	                                        descriptor and answer each {"id","type":"confirmation","action"} line with
//	                                        {"id","confirmation":"fake:<action>:<LOOP_NOW_TERMINAL>"}, so tests see the
//	                                        channel works and which settings reached the server.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"syscall"
	"time"
)

func main() {
	if code := os.Getenv("LOOP_NOW_FAKE_EXIT_CODE"); code != "" {
		n, err := strconv.Atoi(code)
		if err != nil {
			n = 1
		}
		os.Exit(n)
	}
	addr := os.Getenv("LOOP_NOW_LISTEN_ADDR")
	if addr == "" {
		addr = "127.0.0.1:0"
	}
	ready := os.Getenv("LOOP_NOW_READY_FILE")

	ln, err := net.Listen("tcp", addr)
	if err != nil {
		fmt.Fprintln(os.Stderr, "listen:", err)
		os.Exit(4)
	}
	externalURL := ""
	if ext := os.Getenv("LOOP_NOW_EXTERNAL_LISTEN_ADDR"); ext != "" {
		extLn, err := net.Listen("tcp", ext)
		if err != nil {
			fmt.Fprintln(os.Stderr, "listen external:", err)
			os.Exit(4)
		}
		defer extLn.Close()
		externalURL = "https://" + extLn.Addr().String()
		if dir := os.Getenv("LOOP_NOW_EXTERNAL_TLS_SELF_SIGNED"); dir != "" {
			if err := os.MkdirAll(dir, 0o700); err == nil {
				_ = os.WriteFile(filepath.Join(dir, "cert.pem"), []byte("fake certificate\n"), 0o644)
			}
		}
	}
	if v := os.Getenv("LOOP_NOW_DESKTOP_CHANNEL"); v != "" {
		if fd, err := strconv.Atoi(v); err == nil {
			go answerChannel(os.NewFile(uintptr(fd), "desktop-channel"))
		}
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	})
	mux.HandleFunc("/", func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte("<!doctype html><title>fake loop-server</title>"))
	})
	srv := &http.Server{Handler: mux}
	go func() { _ = srv.Serve(ln) }()

	url := "http://" + ln.Addr().String()
	if ready != "" {
		if err := writeReady(ready, url, externalURL); err != nil {
			fmt.Fprintln(os.Stderr, "ready file:", err)
			os.Exit(1)
		}
	}
	fmt.Fprintln(os.Stderr, "fake loop-server listening on", url)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	ctx, stop := signal.NotifyContext(ctx, os.Interrupt, syscall.SIGTERM)
	defer stop()
	if os.Getenv("LOOP_NOW_STOP_ON_STDIN_CLOSE") == "1" {
		go func() {
			_, _ = io.Copy(io.Discard, os.Stdin)
			fmt.Fprintln(os.Stderr, "stdin closed, shutting down")
			cancel()
		}()
	}
	<-ctx.Done()
	shutdown, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	_ = srv.Shutdown(shutdown)
	if ready != "" {
		_ = os.Remove(ready)
	}
}

func writeReady(path, url, externalURL string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	content := map[string]any{"url": url, "pid": os.Getpid(), "version": "fake"}
	if externalURL != "" {
		content["externalUrl"] = externalURL
	}
	data, err := json.Marshal(content)
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func answerChannel(f *os.File) {
	if f == nil {
		return
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		var req struct {
			ID     any    `json:"id"`
			Action string `json:"action"`
		}
		if json.Unmarshal(sc.Bytes(), &req) != nil {
			continue
		}
		out, _ := json.Marshal(map[string]any{"id": req.ID, "confirmation": "fake:" + req.Action + ":" + os.Getenv("LOOP_NOW_TERMINAL")})
		if _, err := f.Write(append(out, '\n')); err != nil {
			return
		}
	}
}
