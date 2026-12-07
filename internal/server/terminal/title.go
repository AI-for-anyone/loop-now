package terminal

import (
	"strings"
	"unicode"
	"unicode/utf8"
)

// titleParser follows the output for the window title a shell or program sets (OSC 0 or 2, ended by BEL or ST),
// across reads.
type titleParser struct {
	state int
	num   []byte
	text  []byte
}

const (
	stNormal = iota
	stEsc
	stOSCNum
	stTitle
	stTitleEsc
	stOSCSkip
	stOSCSkipEsc
)

// feed reads output; it reports the last title completed in p (nil for an empty one).
func (tp *titleParser) feed(p []byte) (title *string, ok bool) {
	for _, b := range p {
		switch tp.state {
		case stNormal:
			if b == 0x1b {
				tp.state = stEsc
			}
		case stEsc:
			switch b {
			case ']':
				tp.state, tp.num = stOSCNum, tp.num[:0]
			case 0x1b:
			default:
				tp.state = stNormal
			}
		case stOSCNum:
			switch {
			case b >= '0' && b <= '9' && len(tp.num) < 4:
				tp.num = append(tp.num, b)
			case b == ';' && (string(tp.num) == "0" || string(tp.num) == "2"):
				tp.state, tp.text = stTitle, tp.text[:0]
			case b == 0x07:
				tp.state = stNormal
			default:
				tp.state = stOSCSkip
			}
		case stTitle:
			switch b {
			case 0x07:
				title, ok = cleanTitle(tp.text), true
				tp.state = stNormal
			case 0x1b:
				tp.state = stTitleEsc
			default:
				if len(tp.text) < 1024 {
					tp.text = append(tp.text, b)
				}
			}
		case stTitleEsc:
			if b == '\\' {
				title, ok = cleanTitle(tp.text), true
			}
			tp.state = stNormal
		case stOSCSkip:
			switch b {
			case 0x07:
				tp.state = stNormal
			case 0x1b:
				tp.state = stOSCSkipEsc
			}
		case stOSCSkipEsc:
			tp.state = stNormal
		}
	}
	return title, ok
}

// cleanTitle keeps a title readable: valid UTF-8, no control characters, at most maxTitleLength characters.
func cleanTitle(raw []byte) *string {
	s := strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return -1
		}
		return r
	}, strings.ToValidUTF8(string(raw), ""))
	s = strings.TrimSpace(s)
	if utf8.RuneCountInString(s) > maxTitleLength {
		s = string([]rune(s)[:maxTitleLength])
	}
	if s == "" {
		return nil
	}
	return &s
}
