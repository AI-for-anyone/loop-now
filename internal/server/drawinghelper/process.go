package drawinghelper

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"sync"
	"time"

	"loop-now/internal/procgroup"
)

// process is one run of the program: a line of JSON for each request on its standard input, one for each answer on its
// standard output.
type process struct {
	cmd    *exec.Cmd
	in     *os.File
	out    *bufio.Reader
	outEnd *os.File
	stderr *tail
	nextID int
	gone   chan struct{} // closed when it has ended
}

type answer struct {
	ID      json.RawMessage `json:"id"`
	OK      bool            `json:"ok"`
	Result  json.RawMessage `json:"result"`
	Error   string          `json:"error"`
	Refused bool            `json:"refused"`
}

func (a answer) outcome() (json.RawMessage, error) {
	switch {
	case a.OK:
		return a.Result, nil
	case a.Refused:
		return nil, &Refusal{Msg: a.Error}
	}
	return nil, fmt.Errorf("the drawing program failed: %s", a.Error)
}

func startProcess(command []string, dir string, env []string) (*process, error) {
	inR, inW, err := os.Pipe()
	if err != nil {
		return nil, err
	}
	outR, outW, err := os.Pipe()
	if err != nil {
		inR.Close()
		inW.Close()
		return nil, err
	}
	p := &process{cmd: exec.Command(command[0], command[1:]...), in: inW, out: bufio.NewReaderSize(outR, 64<<10), outEnd: outR, stderr: &tail{}, gone: make(chan struct{})}
	p.cmd.Dir, p.cmd.Env = dir, env
	p.cmd.Stdin, p.cmd.Stdout, p.cmd.Stderr = inR, outW, p.stderr
	err = procgroup.Start(p.cmd)
	// The process has its own ends; without these, reading ends when it does.
	inR.Close()
	outW.Close()
	if err != nil {
		inW.Close()
		outR.Close()
		return nil, err
	}
	go func() {
		_ = p.cmd.Wait()
		close(p.gone)
	}()
	return p, nil
}

func (p *process) ended() bool {
	select {
	case <-p.gone:
		return true
	default:
		return false
	}
}

// ask sends one request and waits for its answer. After an error the process is of no more use.
func (p *process) ask(do string, request []byte, timeout time.Duration, stopped <-chan struct{}) (answer, error) {
	p.nextID++
	id := strconv.Itoa(p.nextID)
	// The request is an object; its first fields are the id and what to do.
	line := make([]byte, 0, len(request)+len(do)+32)
	line = append(line, `{"id":`+id+`,"do":"`+do+`"`...)
	if rest := request[1:]; len(rest) > 1 {
		line = append(append(line, ','), rest...)
	} else {
		line = append(line, '}')
	}
	line = append(line, '\n')

	type read struct {
		answer
		err error
	}
	done := make(chan read, 1)
	go func() {
		if _, err := p.in.Write(line); err != nil {
			done <- read{err: err}
			return
		}
		text, err := p.out.ReadBytes('\n')
		var a answer
		if err == nil {
			if err = json.Unmarshal(text, &a); err != nil || !bytes.Equal(a.ID, []byte(id)) {
				err = fmt.Errorf("it wrote something else than an answer: %.200s", text)
			}
		}
		done <- read{a, err}
	}()
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case r := <-done:
		return r.answer, r.err
	case <-timer.C:
		return answer{}, ErrTooLong
	case <-stopped:
		return answer{}, ErrStopped
	}
}

// end ends the process and everything it started, and waits until it is gone.
func (p *process) end() {
	// It ends by itself when its input does; what works or hangs does not see that.
	p.in.Close()
	select {
	case <-p.gone:
	case <-time.After(100 * time.Millisecond):
	}
	if err := procgroup.Kill(p.cmd.Process.Pid); err != nil && !errors.Is(err, procgroup.ErrNotFound) {
		_ = p.cmd.Process.Kill()
	}
	<-p.gone
	p.outEnd.Close()
}

// said returns the last of what it wrote to its standard error.
func (p *process) said() string { return p.stderr.String() }

// tail keeps the end of what is written to it.
type tail struct {
	mu   sync.Mutex
	text []byte
}

const tailSize = 4 << 10

func (t *tail) Write(b []byte) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.text = append(t.text, b...)
	if over := len(t.text) - tailSize; over > 0 {
		t.text = append([]byte(nil), t.text[over:]...)
	}
	return len(b), nil
}

func (t *tail) String() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	return string(bytes.TrimSpace(t.text))
}
