package drawings

import (
	"strings"
)

// An element's index is its place from back to front, a "fractional index" as the editor makes them: strings that are
// compared byte by byte, with room for another one between any two. It has an integer part, whose first letter gives its
// length (a0 … az, b00 … bzz; before a0 come Zz … Z0, Yzz …), and maybe a fraction, which does not end in 0. The server
// only makes them for elements that came without one (an Agent or a program that writes a file by hand).

const digits = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"

// integerPart returns the integer part of a place, empty when it is none.
func integerPart(place string) string {
	if place == "" {
		return ""
	}
	n := 0
	switch head := place[0]; {
	case head >= 'a' && head <= 'z':
		n = int(head-'a') + 2
	case head >= 'A' && head <= 'Z':
		n = int('Z'-head) + 2
	}
	if n == 0 || len(place) < n || strings.Trim(place[1:], digits) != "" {
		return ""
	}
	return place[:n]
}

// nextInteger and previousInteger return the integer parts beside one; empty when there is none.
func nextInteger(whole string) string {
	head, rest := whole[0], []byte(whole[1:])
	for i := len(rest) - 1; i >= 0; i-- {
		if d := strings.IndexByte(digits, rest[i]) + 1; d < len(digits) {
			rest[i] = digits[d]
			return string(head) + string(rest)
		}
		rest[i] = '0'
	}
	switch {
	case head == 'z':
		return ""
	case head == 'Z':
		return "a0"
	case head > 'Z':
		return string(head+1) + string(rest) + "0"
	}
	return string(head+1) + string(rest[1:])
}

func previousInteger(whole string) string {
	head, rest := whole[0], []byte(whole[1:])
	for i := len(rest) - 1; i >= 0; i-- {
		if d := strings.IndexByte(digits, rest[i]) - 1; d >= 0 {
			rest[i] = digits[d]
			return string(head) + string(rest)
		}
		rest[i] = 'z'
	}
	switch {
	case head == 'A':
		return ""
	case head == 'a':
		return "Zz"
	case head < 'a':
		return string(head-1) + string(rest) + "z"
	}
	return string(head-1) + string(rest[1:])
}

// placesBetween returns n places in order, after one and before another; empty means there is none on that side, and a
// place before that is not after the other one counts as none.
func placesBetween(after, before string, n int) []string {
	if before <= after {
		before = ""
	}
	out := make([]string, 0, n)
	if after == "" && before != "" {
		if whole := integerPart(before); whole != "" {
			after = previousInteger(whole)
		}
	}
	if before == "" {
		// At the end: whole numbers, as the editor counts.
		next := "a0"
		if after != "" {
			if next = integerPart(after); next != "" {
				next = nextInteger(next)
			}
		}
		for len(out) < n && next != "" {
			out = append(out, next)
			after, next = next, nextInteger(next)
		}
	}
	// In between: the place before it, with a fraction that is smaller than what follows there.
	zeros := ""
	if rest, ok := strings.CutPrefix(before, after); ok {
		zeros = strings.Repeat("0", len(rest)-len(strings.TrimLeft(rest, "0"))+1)
	}
	width := 1
	for room := len(digits); room < n; room *= len(digits) {
		width++
	}
	for i := len(out); i < n; i++ {
		number := make([]byte, width)
		for k, v := width-1, i; k >= 0; k, v = k-1, v/len(digits) {
			number[k] = digits[v%len(digits)]
		}
		out = append(out, after+zeros+string(number)+"V")
	}
	return out
}
