package apitypes

import (
	"testing"

	"loop-now/internal/server/store"
)

// A Pi command run recorded before 2026-11-28 keeps the notices an extension gave (the command's output); one recorded
// since has none and reads as an empty list.
func TestRunCommandNoticesOfEarlierRuns(t *testing.T) {
	name := "grok-cli-accounts"
	old := FromRun(store.Run{PiCommand: &name, PiCommandHandled: true, PiCommandNotices: []byte(`{"notices":[{"level":"warning","message":"Weekly Limit\n   Used 1%"}],"truncated":true}`)})
	if c := old.PiCommand; c == nil || !c.Handled || len(c.Notices) != 1 || c.Notices[0].Level != "warning" || c.Notices[0].Message != "Weekly Limit\n   Used 1%" || !c.Truncated {
		t.Fatalf("earlier run: %+v", old.PiCommand)
	}
	now := FromRun(store.Run{PiCommand: &name, PiCommandHandled: true})
	if c := now.PiCommand; c == nil || c.Notices == nil || len(c.Notices) != 0 || c.Truncated {
		t.Fatalf("run since: %+v", now.PiCommand)
	}
}
