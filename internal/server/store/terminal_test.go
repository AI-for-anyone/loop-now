package store_test

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/store"
	"loop-now/internal/testutil/sqlitetest"
)

func TestTerminalSwitchAndUsage(t *testing.T) {
	s := sqlitetest.NewStore(t)
	ctx := context.Background()
	if on, err := s.GetTerminalEnabled(ctx); err != nil || on {
		t.Fatalf("off at first: %v %v", on, err)
	}
	if err := s.PutTerminalEnabled(ctx, true); err != nil {
		t.Fatal(err)
	}
	if on, err := s.GetTerminalEnabled(ctx); err != nil || !on {
		t.Fatalf("saved on: %v %v", on, err)
	}

	now := time.Now().UTC().Truncate(time.Millisecond)
	str := func(v string) *string { return &v }
	term, number := uuid.New(), 3
	old := store.TerminalUsage{At: now.Add(-31 * 24 * time.Hour), Kind: "enabled", ByKind: str("computer")}
	if err := s.AddTerminalUsage(ctx, old, old.At.Add(-time.Hour)); err != nil {
		t.Fatal(err)
	}
	opened := store.TerminalUsage{At: now, Kind: "opened", ByKind: str("device"), ByDeviceID: &term, ByDeviceName: str("phone"), TerminalID: &term, TerminalNumber: &number}
	if err := s.AddTerminalUsage(ctx, opened, now.Add(-30*24*time.Hour)); err != nil {
		t.Fatal(err)
	}
	ended := store.TerminalUsage{At: now.Add(time.Second), Kind: "ended", TerminalID: &term, TerminalNumber: &number, EndReason: str("idle")}
	if err := s.AddTerminalUsage(ctx, ended, now.Add(-30*24*time.Hour)); err != nil {
		t.Fatal(err)
	}
	list, err := s.ListTerminalUsage(ctx, now.Add(-30*24*time.Hour), 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 2 || list[0].Kind != "ended" || list[1].Kind != "opened" {
		t.Fatalf("the newest first, the 31-day-old one pruned: %+v", list)
	}
	if got := list[1]; *got.ByDeviceName != "phone" || *got.TerminalNumber != 3 || *got.TerminalID != term || !got.At.Equal(now) || got.EndReason != nil {
		t.Fatalf("fields kept: %+v", got)
	}
	if got := list[0]; got.ByKind != nil || *got.EndReason != "idle" {
		t.Fatalf("an end by itself has no actor: %+v", got)
	}
}

// TestPruneTerminalUsage: entries older than the cutoff go without any new entry being written.
func TestPruneTerminalUsage(t *testing.T) {
	s := sqlitetest.NewStore(t)
	ctx := context.Background()
	now := time.Now().UTC()
	for _, at := range []time.Time{now.Add(-31 * 24 * time.Hour), now.Add(-31 * 24 * time.Hour), now.Add(-time.Hour)} {
		if _, err := s.Pool.Exec(ctx, `INSERT INTO terminal_usage (id, at, kind, by_kind) VALUES ($1, $2, 'enabled', 'computer')`, uuid.New(), at); err != nil {
			t.Fatal(err)
		}
	}
	n, err := s.PruneTerminalUsage(ctx, now.Add(-store.TerminalUsageKeep))
	if err != nil || n != 2 {
		t.Fatalf("pruned %d %v, want 2", n, err)
	}
	var left int
	if err := s.Pool.QueryRow(ctx, `SELECT count(*) FROM terminal_usage`).Scan(&left); err != nil || left != 1 {
		t.Fatalf("left %d %v", left, err)
	}
}

func TestDeviceTerminalPermission(t *testing.T) {
	s := sqlitetest.NewStore(t)
	ctx := context.Background()
	now := time.Now().UTC()
	account := "acct_1"
	d, err := s.InsertDeviceSession(ctx, store.DeviceSession{ID: uuid.New(), Name: "phone", CreatedAt: now, LastSeenAt: now,
		PairedVia: store.PairedViaAccount, PairedAccountID: &account}, make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	if d.PairedVia != store.PairedViaAccount || *d.PairedAccountID != account || d.TerminalAllowed {
		t.Fatalf("paired through the account, not allowed: %+v", d)
	}
	code, err := s.InsertDeviceSession(ctx, store.DeviceSession{ID: uuid.New(), Name: "laptop", CreatedAt: now, LastSeenAt: now}, make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	if code.PairedVia != store.PairedViaCode || code.PairedAccountID != nil {
		t.Fatalf("a code by default: %+v", code)
	}
	if got, err := s.SetDeviceTerminalAllowed(ctx, code.ID, true); err != nil || !got.TerminalAllowed {
		t.Fatalf("allowed: %+v %v", got, err)
	}
	if got, _, err := s.LookupDeviceSession(ctx, code.ID); err != nil || !got.TerminalAllowed || got.PairedVia != store.PairedViaCode {
		t.Fatalf("read back: %+v %v", got, err)
	}
	if _, err := s.SetDeviceTerminalAllowed(ctx, uuid.New(), true); !store.IsNotFound(err) {
		t.Fatalf("no such device: %v", err)
	}
}
