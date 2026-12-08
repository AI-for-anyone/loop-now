package httpapi

import (
	"strings"
	"testing"
	"unicode/utf8"

	"loop-now/internal/server/executor"
)

func TestPromptChangeShowsThePartThatDiffers(t *testing.T) {
	sp := func(s string) *string { return &s }
	line := func(i int) string { return strings.Repeat("x", 40) + " line " + strings.Repeat("y", i%7) + "\n" }
	var b strings.Builder
	for i := 0; i < 600; i++ {
		b.WriteString(line(i))
	}
	long := b.String()

	// A new Prompt is its text, cut to 16 KiB.
	if _, to := promptChange(nil, sp("short")); to == nil || *to != "short" {
		t.Fatalf("new: %v", to)
	}
	if _, to := promptChange(nil, &long); len(*to) > executor.MaxPermissionDetail || !strings.HasSuffix(*to, "…") || strings.HasPrefix(*to, "…") {
		t.Fatalf("new long Prompt: %d bytes", len(*to))
	}

	// A change in the middle: three lines on each side, marked as cut at both ends.
	mid := strings.Replace(long, line(300), "changed here\n", 1)
	from, to := promptChange(&long, &mid)
	if !strings.HasPrefix(*from, "…") || !strings.HasSuffix(*from, "…") || !strings.Contains(*to, "changed here\n") || strings.Count(*to, "\n") != 7 {
		t.Fatalf("middle: from %q to %q", *from, *to)
	}

	// A change at the very start is not marked as cut there.
	head := "Start differently.\n" + long[len(line(0)):]
	if from, to := promptChange(&long, &head); strings.HasPrefix(*from, "…") || !strings.HasPrefix(*to, "Start differently.") {
		t.Fatalf("start: %q %q", *from, *to)
	}

	// Characters of several bytes are never cut in half, even where two of them share their first bytes.
	const step, other, two = "写清楚每一步。\n", "写清楚每二步。\n", "二" // check-english: zh (multi-byte text must not be cut inside a character)
	zh := strings.Repeat(step, 2000)
	zh2 := strings.Replace(zh, step, other, 1)
	from, to = promptChange(&zh, &zh2)
	if !utf8.ValidString(*from) || !utf8.ValidString(*to) || !strings.Contains(*to, two) || len(*to) > 1024 {
		t.Fatalf("multi-byte: %q %q", *from, *to)
	}
}
