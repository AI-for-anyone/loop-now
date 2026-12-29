package gitworkspace

import (
	"context"
	"errors"
	"log/slog"
	"regexp"
	"time"
)

// pauses are the waits before the second and each later try to reach a remote (37 seconds in all); tests shorten them.
var pauses = []time.Duration{2 * time.Second, 5 * time.Second, 10 * time.Second, 20 * time.Second}

// retryFor bounds the failed tries and the pauses together: no try begins once they have taken longer. A try that
// itself took that long (a timeout) is therefore not repeated.
var retryFor = 50 * time.Second

// reach runs try, which talks to a remote, and runs it again after a pause when the remote could not be reached, a few
// times within less than a minute; it returns the last error. What waiting cannot help (see refused) and failures of
// other git commands are returned at once. The pause ends when ctx does. try takes and releases the repository's lock
// itself, so a pause never holds up the repository's other tasks. log gets one line for each failed try to reach the
// remote.
func reach(ctx context.Context, log *slog.Logger, try func() error) error {
	var spent time.Duration // by failed commands and pauses; waiting for the lock does not count
	for n := 0; ; n++ {
		err := try()
		var e *Error
		if err == nil || ctx.Err() != nil || !errors.As(err, &e) || !e.remote() {
			return err
		}
		spent += e.Took
		if n >= len(pauses) || spent+pauses[n] > retryFor || refused(e.Output) {
			if log != nil {
				log.Warn("could not reach the repository's remote", "try", n+1, "error", err)
			}
			return err
		}
		if log != nil {
			log.Warn("could not reach the repository's remote; trying again", "try", n+1, "after", pauses[n], "error", err)
		}
		pause := time.NewTimer(pauses[n])
		select {
		case <-ctx.Done():
			pause.Stop()
			return ctx.Err()
		case <-pause.C:
		}
		spent += pauses[n]
	}
}

// remote reports whether the command talks to a remote.
func (e *Error) remote() bool {
	sub := subcommand(e.Args)
	return len(sub) > 0 && (sub[0] == "fetch" || sub[0] == "ls-remote")
}

// refusals are the messages of git, ssh and the hosts for what stays as it is however often it is tried: access that
// is not given, and a remote or repository that is not there.
var refusals = regexp.MustCompile(`(?i)` +
	`permission denied|too many authentication failures|host key verification failed|` + // ssh
	`authentication failed for|could not read (username|password)|returned error: (401|403|404)|` + // https
	`repository not found|repository '.*' not found|(does not exist|could not be found) or you (don't|do not) have|` + // hosts
	`ERROR: permission to .* denied|repository access denied|SAML SSO|` +
	`does not appear to be a git repository|couldn't find remote ref`) // git itself

// refused reports whether git's output says that trying again cannot help. Git ends both kinds of failure with "Could
// not read from remote repository", so only the line with the cause counts; a cause that is not known is not a refusal.
func refused(output string) bool { return refusals.MatchString(output) }
