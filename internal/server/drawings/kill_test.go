package drawings

import (
	"bufio"
	"fmt"
	"math/rand/v2"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/store"
	"loop-now/internal/testutil/sqlitetest"
)

const killDir = "LOOP_NOW_TEST_DRAWINGS_KILL_DIR"

func serviceIn(st *store.Store, dir string) *Service {
	return &Service{Store: st, ContextDir: filepath.Join(dir, "context"), KeepDir: filepath.Join(dir, "platform", "drawings")}
}

// TestKilledHelper is the server that TestKilledRightAfterTheAnswer kills: it draws and says what was answered.
func TestKilledHelper(t *testing.T) {
	dir := os.Getenv(killDir)
	if dir == "" {
		t.Skip("runs only as the helper of TestKilledRightAfterTheAnswer")
	}
	st := sqlitetest.NewStoreIn(t, filepath.Join(dir, "db"))
	defer st.Close()
	s := serviceIn(st, dir)
	id := uuid.MustParse(os.Getenv(killDir + "_ID"))
	for i := 0; ; i++ {
		element := os.Getenv(killDir+"_ROUND") + "-" + strconv.Itoa(i)
		out, err := s.Apply(ctx, id, Person(), change(el(element, 1, `"text":"`+strings.Repeat("x", 2000)+`"`)))
		if err != nil {
			fmt.Println("error", err)
			return
		}
		fmt.Println("answered", element, out.Revision)
	}
}

// A change that was answered is there after the server is killed, whenever that happens, and the revision goes on.
func TestKilledRightAfterTheAnswer(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, "db"), 0o700); err != nil {
		t.Fatal(err)
	}
	st := sqlitetest.NewStoreIn(t, filepath.Join(dir, "db"))
	dc, err := st.EnsureDefaults(ctx, "Default org", "Default project")
	if err != nil {
		t.Fatal(err)
	}
	s := serviceIn(st, dir)
	d, err := s.Create(ctx, dc.Project.ID, Person(), Input{Name: "Plan"})
	if err != nil {
		t.Fatal(err)
	}
	s.Close(ctx)
	st.Close()

	var answered []string
	var revision int64
	for round := range 5 {
		cmd := exec.Command(os.Args[0], "-test.run", "^TestKilledHelper$")
		cmd.Env = append(os.Environ(), killDir+"="+dir, killDir+"_ID="+d.ID.String(), fmt.Sprintf("%s_ROUND=%d", killDir, round))
		out, err := cmd.StdoutPipe()
		if err != nil {
			t.Fatal(err)
		}
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		enough := 5 + rand.IntN(20)
		var last int64
		lines := bufio.NewScanner(out)
		for n := 0; lines.Scan(); {
			f := strings.Fields(lines.Text())
			if len(f) != 3 || f[0] != "answered" {
				if len(f) > 0 && f[0] == "error" {
					t.Error(lines.Text())
				}
				continue
			}
			answered = append(answered, f[1])
			last, _ = strconv.ParseInt(f[2], 10, 64)
			if last <= revision {
				t.Errorf("round %d: revision %d after %d", round, last, revision)
			}
			if n++; n == enough {
				time.Sleep(time.Duration(rand.IntN(2000)) * time.Microsecond) // anywhere within the next change
				_ = cmd.Process.Kill()
			}
		}
		_ = cmd.Wait()

		st := sqlitetest.NewStoreIn(t, filepath.Join(dir, "db"))
		s := serviceIn(st, dir)
		c, err := s.Open(ctx, d.ID)
		if err != nil {
			t.Fatal(err)
		}
		have := " " + states(c.Elements) + " "
		for _, id := range answered {
			if !strings.Contains(have, " "+id+":1 ") {
				t.Errorf("round %d: %s was answered and is lost", round, id)
			}
		}
		if c.Revision < last {
			t.Errorf("round %d: revision %d was answered, now it is %d", round, last, c.Revision)
		}
		revision = c.Revision
		if list, err := s.List(ctx, &dc.Project.ID); err != nil || len(list) != 1 || !list[0].Readable || list[0].ElementCount != len(c.Elements) {
			t.Errorf("round %d: listed as %+v, %v", round, list, err)
		}
		s.Close(ctx)
		st.Close()
	}
	if len(answered) < 25 {
		t.Errorf("only %d changes were answered", len(answered))
	}
}
