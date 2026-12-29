package progress

import (
	"bufio"
	"fmt"
	"math/rand/v2"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"loop-now/internal/testutil/sqlitetest"
)

const killDir = "LOOP_NOW_TEST_PROGRESS_KILL_DIR"

// TestKilledHelper is the server that TestKilled kills: its tasks change all the time.
func TestKilledHelper(t *testing.T) {
	dir := os.Getenv(killDir)
	if dir == "" {
		t.Skip("runs only as the helper of TestKilled")
	}
	e := newEnvIn(t, sqlitetest.NewStoreIn(t, filepath.Join(dir, "db")), dir)
	if err := e.st.Pool.QueryRow(ctx, `SELECT coalesce(max(number), 0) FROM task_records`).Scan(&e.number); err != nil {
		t.Fatal(err)
	}
	for {
		r := e.task(fmt.Sprint("A task ", rand.IntN(1e9)))
		e.look()
		fmt.Println("looked")
		r.View.Task.Title += ", with a longer name than before"
		e.write(r, false)
		e.look()
		e.finish(r)
		e.look()
	}
}

// The server is killed at any moment while the drawing changes all the time: afterwards everything is right again, nothing
// is there twice, and no card counts as moved, not even one a person changed before.
func TestKilled(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, "db"), 0o700); err != nil {
		t.Fatal(err)
	}
	for round := range 5 {
		cmd := exec.Command(os.Args[0], "-test.run", "^TestKilledHelper$")
		cmd.Env = append(os.Environ(), killDir+"="+dir)
		out, err := cmd.StdoutPipe()
		if err != nil {
			t.Fatal(err)
		}
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		lines := bufio.NewScanner(out)
		for lines.Scan() && lines.Text() != "looked" {
		}
		time.Sleep(time.Duration(rand.IntN(150)) * time.Millisecond)
		_ = cmd.Process.Kill()
		_ = cmd.Wait()

		st := sqlitetest.NewStoreIn(t, filepath.Join(dir, "db"))
		e := newEnvIn(t, st, dir)
		pending := e.state().Pending != nil
		e.look()
		kept := e.state()
		for _, c := range kept.Cards {
			if c.Moved || c.Typed != "" || c.Text != "" {
				t.Errorf("round %d (pending: %v): %+v", round, pending, c)
			}
		}
		if len(kept.Gone) > 0 || len(kept.Off) > 0 || kept.Pending != nil || len(e.all()) != 1 {
			t.Errorf("round %d (pending: %v): gone %v, off %v, %d drawings", round, pending, kept.Gone, kept.Off, len(e.all()))
		}
		var tasks int
		if err := st.Pool.QueryRow(ctx, `SELECT min(count(*), $1) + (SELECT count(*) FROM task_records WHERE ended_at IS NULL) FROM task_records WHERE status = 'completed'`, mostDone).Scan(&tasks); err != nil {
			t.Fatal(err)
		}
		c := e.content()
		cards := 0
		for _, raw := range c.Elements {
			if strings.Contains(string(raw), `"id":"progress-task-`) {
				cards++
			}
		}
		if cards != tasks {
			t.Errorf("round %d: %d cards for %d tasks", round, cards, tasks)
		}
		e.look()
		if now := e.content().Revision; now != c.Revision {
			t.Errorf("round %d: another look changes something", round)
		}
		// From now on a person counts as who changed these last.
		for _, raw := range c.Elements {
			id := strings.SplitN(string(raw), `"id":"`, 2)[1]
			e.change(id[:strings.Index(id, `"`)], values{"opacity": 90.0})
		}
		e.d.Close(ctx)
		st.Close()
	}
}
