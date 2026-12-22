package runtimes

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os/exec"
	"strings"
	"time"

	"loop-now/internal/procgroup"
)

// quotaOutputLimit is how much output of a usage command is read; one that writes more is ended.
const quotaOutputLimit = 8 << 20

var (
	errQuotaOutput  = errors.New("it wrote too much output")
	errQuotaStopped = errors.New("it was stopped because of its output")
)

// run runs one command of the CLI, without input, and returns its output. It runs in a process group of its own, which
// is ended when ctx ends and also after the command has ended, so nothing it started stays. line, when not nil, gets
// each line of standard output as it comes; returning false ends the command at once. The error says how the command
// ended and never what it wrote, which may name the account; the output comes back with it.
func (cli quotaCLI) run(ctx context.Context, line func([]byte) bool, args ...string) (stdout, stderr string, err error) {
	ctx, stop := context.WithCancelCause(ctx)
	defer stop(nil)
	cmd := exec.CommandContext(ctx, cli.bin, args...)
	cmd.Env, cmd.Dir = cli.env, cli.dir
	cmd.Cancel = procgroup.Cancel(cmd)
	cmd.WaitDelay = 2 * time.Second
	out := &quotaOutput{line: line, stop: stop}
	errOut := &quotaOutput{stop: stop}
	cmd.Stdout, cmd.Stderr = out, errOut
	command := "the usage command (" + strings.TrimSpace(strings.Join(args, " ")) + ")"
	if err := procgroup.Start(cmd); err != nil {
		return "", "", errors.New(command + " could not be started")
	}
	err = cmd.Wait()
	_ = procgroup.Kill(cmd.Process.Pid)
	if rest := out.buf.Bytes()[out.passed:]; out.line != nil && len(rest) > 0 {
		out.line(rest) // the last line had no line break
	}
	stdout, stderr = out.buf.String(), errOut.buf.String()
	var exit *exec.ExitError
	switch cause := context.Cause(ctx); {
	case errors.Is(cause, context.DeadlineExceeded):
		return stdout, stderr, errors.New(command + " took too long")
	case cause != nil:
		return stdout, stderr, fmt.Errorf("%s: %w", command, cause)
	case errors.As(err, &exit):
		return stdout, stderr, fmt.Errorf("%s failed: %s", command, exit.ProcessState.String())
	}
	// What is left (exec.ErrWaitDelay) is a command that ended well while a process it started held its output open.
	return stdout, stderr, nil
}

// quotaOutput collects a command's output up to quotaOutputLimit and passes its whole lines on.
type quotaOutput struct {
	buf    bytes.Buffer // not embedded: its ReadFrom would take the output past Write
	line   func([]byte) bool
	stop   context.CancelCauseFunc
	passed int // how much of the buffer was passed on
}

func (o *quotaOutput) Write(p []byte) (int, error) {
	if o.buf.Len()+len(p) > quotaOutputLimit {
		o.stop(errQuotaOutput)
		return len(p), nil
	}
	_, _ = o.buf.Write(p)
	for o.line != nil {
		n := bytes.IndexByte(o.buf.Bytes()[o.passed:], '\n')
		if n < 0 {
			break
		}
		if !o.line(o.buf.Bytes()[o.passed : o.passed+n]) {
			o.line = nil
			o.stop(errQuotaStopped)
		}
		o.passed += n + 1
	}
	return len(p), nil
}
