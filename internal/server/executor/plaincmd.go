package executor

import "strings"

// PlainLoopctl reports whether a command line is one plain loopctl call, which Loop Now lets an Agent run without the
// CLI's own command card: loopctl's writes are asked about by Loop Now itself (a manage request), and its reads touch
// nothing outside Loop Now. Plain means: the first word is loopctl; every word is literal (quoted, escaped or made of
// ordinary characters: no $, backquotes, globs, ;, &, |, (, ), < or > outside quotes, so the shell runs nothing else and
// expands nothing); at most one here-document whose delimiter is quoted (so its body is literal), and 2>&1. The config
// group and --out (which write files) are never plain. A shell wrapper as a runtime may give it (`/bin/zsh -lc '…'`) is
// looked into when the shell is a trusted one (see TrustedShell).
func PlainLoopctl(command string) bool {
	words, ok := plainWords(command)
	if !ok || len(words) == 0 {
		return false
	}
	if len(words) == 3 && TrustedShell(words[0]) && (words[1] == "-c" || words[1] == "-lc") {
		return PlainLoopctl(words[2])
	}
	if words[0] != "loopctl" {
		return false
	}
	for i, w := range words[1:] {
		if i == 0 && w == "config" {
			return false
		}
		if w == "--out" || strings.HasPrefix(w, "--out=") {
			return false
		}
	}
	return true
}

// trustedShells are the shells, at their fixed system places, whose `-c` command a plain call may be wrapped in. Named
// only by its name a shell is whatever PATH finds first, and anywhere else it may be a program an Agent wrote, so the
// command it runs is not known: such a call keeps the CLI's own card.
var trustedShells = map[string]bool{
	"/bin/sh": true, "/bin/bash": true, "/bin/zsh": true,
	"/usr/bin/sh": true, "/usr/bin/bash": true, "/usr/bin/zsh": true,
}

// TrustedShell reports whether word names a shell whose command Loop Now looks into (exactly one of trustedShells).
func TrustedShell(word string) bool { return trustedShells[word] }

// plainWords splits a command line into its words the way a POSIX shell would, or false when the line is not plain (see
// PlainLoopctl). A here-document's body is not a word.
func plainWords(s string) ([]string, bool) {
	var (
		words   []string
		cur     strings.Builder
		inWord  bool
		heredoc string // the delimiter of a here-document whose body starts at the next newline
		strip   bool   // <<-: leading tabs are stripped from the body lines and the delimiter line
		hadDoc  bool
	)
	end := func() {
		if inWord {
			words = append(words, cur.String())
			cur.Reset()
			inWord = false
		}
	}
	r := []rune(s)
	for i := 0; i < len(r); i++ {
		c := r[i]
		switch {
		case c == ' ' || c == '\t':
			end()
		case c == '\n':
			end()
			if heredoc == "" {
				// Only blank lines may follow the command.
				return words, strings.TrimSpace(string(r[i:])) == ""
			}
			rest, ok := skipBody(string(r[i+1:]), heredoc, strip)
			if !ok {
				return nil, false
			}
			return words, strings.TrimSpace(rest) == ""
		case c == '\\':
			if i+1 >= len(r) {
				return nil, false
			}
			i++
			if r[i] == '\n' {
				continue // a line continuation
			}
			cur.WriteRune(r[i])
			inWord = true
		case c == '\'':
			j := i + 1
			for j < len(r) && r[j] != '\'' {
				j++
			}
			if j >= len(r) {
				return nil, false
			}
			cur.WriteString(string(r[i+1 : j]))
			inWord, i = true, j
		case c == '"':
			j := i + 1
			for {
				if j >= len(r) {
					return nil, false
				}
				if r[j] == '"' {
					break
				}
				switch r[j] {
				case '$', '`':
					return nil, false
				case '\\':
					if j+1 >= len(r) {
						return nil, false
					}
					// Inside double quotes a backslash escapes only these; before anything else it stays.
					switch n := r[j+1]; {
					case n == '\n':
					case strings.ContainsRune("\"\\$`", n):
						cur.WriteRune(n)
					default:
						cur.WriteRune('\\')
						cur.WriteRune(n)
					}
					j += 2
					continue
				}
				cur.WriteRune(r[j])
				j++
			}
			inWord, i = true, j
		case c == '<':
			// Only one here-document with a quoted delimiter.
			if inWord || hadDoc || i+1 >= len(r) || r[i+1] != '<' {
				return nil, false
			}
			i += 2
			if i < len(r) && r[i] == '-' {
				strip = true
				i++
			}
			for i < len(r) && (r[i] == ' ' || r[i] == '\t') {
				i++
			}
			delim, quoted, n := delimiter(r[i:])
			if !quoted || delim == "" {
				return nil, false
			}
			heredoc, hadDoc = delim, true
			i += n - 1
		case c == '2' && !inWord && strings.HasPrefix(string(r[i:]), "2>&1") && (i+4 == len(r) || r[i+4] == ' ' || r[i+4] == '\t' || r[i+4] == '\n'):
			i += 3 // stderr to stdout writes nothing anywhere
		case strings.ContainsRune("$`;&|()<>*?[#", c):
			if c == '#' && inWord {
				cur.WriteRune(c)
				continue
			}
			return nil, false
		default:
			cur.WriteRune(c)
			inWord = true
		}
	}
	end()
	if heredoc != "" {
		return nil, false // a here-document with no body
	}
	return words, true
}

// delimiter reads a here-document's delimiter word at the start of r: its text without quotes, whether any part of it
// was quoted (only then is the body literal), and how many runes it took.
func delimiter(r []rune) (string, bool, int) {
	var b strings.Builder
	quoted := false
	i := 0
	for i < len(r) {
		c := r[i]
		switch {
		case c == '\'' || c == '"':
			j := i + 1
			for j < len(r) && r[j] != c {
				j++
			}
			if j >= len(r) {
				return "", false, i
			}
			b.WriteString(string(r[i+1 : j]))
			quoted, i = true, j+1
		case c == ' ' || c == '\t' || c == '\n' || strings.ContainsRune("$`;&|()<>\\", c):
			return b.String(), quoted, i
		default:
			b.WriteRune(c)
			i++
		}
	}
	return b.String(), quoted, i
}

// skipBody skips a here-document's body up to and including its delimiter line, and returns what follows; false when
// the delimiter line never comes.
func skipBody(s, delim string, strip bool) (string, bool) {
	for s != "" {
		line, rest, found := strings.Cut(s, "\n")
		if strip {
			line = strings.TrimLeft(line, "\t")
		}
		if line == delim {
			return rest, true
		}
		if !found {
			break
		}
		s = rest
	}
	return "", false
}
