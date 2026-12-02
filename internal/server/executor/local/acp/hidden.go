package acp

import "strings"

// hiddenText leaves the texts an agent writes into its replies for itself (Options.Hidden) out of a reply that comes
// in chunks: a chunk's end that may be the start of one is held until the next chunk tells.
type hiddenText struct {
	pending string
	removed bool // a hidden text was left out
}

// feed takes the next chunk and returns what can be passed on now.
func (h *hiddenText) feed(hidden []string, chunk string) string {
	if len(hidden) == 0 {
		return chunk
	}
	s := h.pending + chunk
	for {
		before := s
		for _, m := range hidden {
			if m != "" && strings.Contains(s, m) {
				s = strings.ReplaceAll(s, m, "")
				h.removed = true
			}
		}
		if s == before {
			break
		}
	}
	held := 0
	for _, m := range hidden {
		for n := min(len(m)-1, len(s)); n > held; n-- {
			if strings.HasSuffix(s, m[:n]) {
				held = n
				break
			}
		}
	}
	h.pending = s[len(s)-held:]
	return s[:len(s)-held]
}

// flush returns what is still held at the end of the reply: it was not a hidden text after all.
func (h *hiddenText) flush() string {
	out := h.pending
	h.pending = ""
	return out
}
