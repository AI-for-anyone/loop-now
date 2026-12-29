package drawings

import (
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

// fileExt ends the name of every drawing's file.
const fileExt = ".excalidraw"

// A name has at most maxNameRunes characters (the DrawingName schema) and, as file systems allow 255 bytes for a file's
// name, at most maxNameBytes bytes: 80 Chinese characters fit, 80 emoji do not.
const (
	maxNameRunes = 80
	maxNameBytes = 255 - len(fileExt)
)

// reservedNames are names Windows keeps for devices, whatever follows the first dot.
var reservedNames = regexp.MustCompile(`(?i)^(con|prn|aux|nul|com[0-9]|lpt[0-9])$`)

// cleanName checks a name someone gives a drawing (the DrawingName schema) and returns it without the spaces around it.
func cleanName(name string) (string, error) {
	name = strings.TrimSpace(name)
	switch {
	case name == "":
		return "", errors.New("must not be empty")
	case !utf8.ValidString(name):
		return "", errors.New("must be valid UTF-8")
	case utf8.RuneCountInString(name) > maxNameRunes || len(name) > maxNameBytes:
		return "", fmt.Errorf("must be at most %d characters and %d bytes", maxNameRunes, maxNameBytes)
	case strings.ContainsAny(name, `/\:*?"<>|`):
		return "", errors.New(`must not contain / \ : * ? " < > |`)
	case strings.ContainsFunc(name, unicode.IsControl):
		return "", errors.New("must not contain control characters")
	case strings.HasPrefix(name, "."):
		return "", errors.New("must not begin with a dot")
	}
	if first, _, _ := strings.Cut(name, "."); reservedNames.MatchString(strings.TrimSpace(first)) {
		return "", errors.New("is a name Windows reserves")
	}
	return name, nil
}

var numbered = regexp.MustCompile(`^(.+) ([1-9][0-9]?)$`)

// freeName returns name, or when it is taken name with the first number that is free: "Plan 2", and after "Plan 2" of a
// drawing "Plan" it is "Plan 3".
func freeName(name string, taken func(string) bool) string {
	if !taken(name) {
		return name
	}
	base, n := name, 2
	if m := numbered.FindStringSubmatch(name); m != nil && taken(m[1]) {
		base = m[1]
		n, _ = strconv.Atoi(m[2])
	}
	for ; ; n++ {
		if next := withNumber(base, n); !taken(next) {
			return next
		}
	}
}

// withNumber adds a number to a name, cutting the name when both together would be too long.
func withNumber(name string, n int) string {
	suffix := " " + strconv.Itoa(n)
	for utf8.RuneCountInString(name)+len(suffix) > maxNameRunes || len(name)+len(suffix) > maxNameBytes {
		_, size := utf8.DecodeLastRuneInString(name)
		name = name[:len(name)-size]
	}
	return strings.TrimRight(name, " ") + suffix
}
