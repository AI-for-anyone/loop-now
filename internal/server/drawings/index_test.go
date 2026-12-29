package drawings

import (
	"slices"
	"testing"
)

// Places are in order, all between the neighbours, and what the editor takes as a place: an integer part whose first
// letter gives its length, and a fraction that does not end in 0.
func TestPlacesBetween(t *testing.T) {
	for _, c := range []struct {
		after, before string
		n             int
	}{
		{"", "", 5}, {"", "", 5000}, {"a0", "", 3}, {"az", "", 100}, {"a5V", "", 2}, {"a0", "a1", 200}, {"a0", "a0V", 3}, {"a0", "a00V", 3}, {"a0", "a001", 70},
		{"", "a0", 3}, {"", "a5", 1}, {"", "b00", 2}, {"", "Zz", 1}, {"a3", "a3", 2}, {"a7", "a2", 2}, {"", "a0V", 2},
	} {
		got := placesBetween(c.after, c.before, c.n)
		if len(got) != c.n || !slices.IsSorted(got) || len(slices.Compact(slices.Clone(got))) != c.n {
			t.Fatalf("placesBetween(%q, %q, %d): not %d places in order: %q", c.after, c.before, c.n, c.n, got)
		}
		if got[0] <= c.after || (c.before > c.after && got[c.n-1] >= c.before) {
			t.Errorf("placesBetween(%q, %q): %q … %q lie outside", c.after, c.before, got[0], got[c.n-1])
		}
		for _, p := range got {
			if whole := integerPart(p); whole == "" || (len(p) > len(whole) && p[len(p)-1] == '0') {
				t.Fatalf("placesBetween(%q, %q): %q is not a place", c.after, c.before, p)
			}
		}
	}
	if got := placesBetween("", "", 3); !slices.Equal(got, []string{"a0", "a1", "a2"}) {
		t.Errorf("the first places: %q", got)
	}
	if got := placesBetween("az", "", 1); got[0] != "b00" {
		t.Errorf("after az: %q", got)
	}
}
