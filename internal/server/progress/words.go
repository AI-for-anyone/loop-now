package progress

import (
	"fmt"
	"regexp"
	"strings"
	"time"
	"unicode"
)

// tongue is what the platform itself writes in a progress drawing, in one language.
type tongue struct {
	file                string // the drawing's name
	title               func(project string) string
	done, next, other   string
	doing               func(tasks int) string
	preparing, approval string
	asks, stuck         func(what string) string
	updated             func(at time.Time) string
	between             string // two steps at once
	waiting, blocked    string // without anything to say after it
}

// tongues are the languages. check-english: zh (the drawing's words in both languages)
var tongues = map[string]tongue{
	"en": {
		file:  "Progress",
		title: func(project string) string { return project + " progress" },
		done:  "Done", next: "Next", other: "Other",
		doing: func(tasks int) string {
			switch tasks {
			case 0:
				return "In progress"
			case 1:
				return "In progress (1 task)"
			}
			return fmt.Sprintf("In progress (%d tasks)", tasks)
		},
		preparing: "Getting ready", approval: "Waiting for your approval",
		asks:    func(what string) string { return "Waiting for you · " + what },
		stuck:   func(what string) string { return "Stuck · " + what },
		updated: func(at time.Time) string { return at.Format("Updated Jan 2, 15:04") },
		between: ", ", waiting: "Waiting for you", blocked: "Stuck",
	},
	"zh": {
		file:  "进度",
		title: func(project string) string { return project + " 进度" },
		done:  "做好了", next: "接下来", other: "其他",
		doing: func(tasks int) string {
			if tasks == 0 {
				return "正在做"
			}
			return fmt.Sprintf("正在做（%d 个任务）", tasks)
		},
		preparing: "正在准备", approval: "在等你批准",
		asks:    func(what string) string { return "在等你 · " + what },
		stuck:   func(what string) string { return "卡住了 · " + what },
		updated: func(at time.Time) string { return at.Format("1 月 2 日 15:04 更新") },
		between: "、", waiting: "在等你", blocked: "卡住了",
	},
}

// The time at the end of the line below the title. check-english: zh (as the platform writes it in Chinese)
var timeAtTheEnd = regexp.MustCompile(`(?:^|\s*·\s*)(?:\d{1,2} 月 \d{1,2} 日 \d{2}:\d{2} 更新|Updated [A-Z][a-z]{2} \d{1,2}, \d{2}:\d{2})\s*$`)

func noteLine(in tongue, note string, at time.Time) string {
	if note == "" {
		return in.updated(at)
	}
	return note + " · " + in.updated(at)
}

// withoutTime is the note in the line below the title, and whether the time is still behind it.
func withoutTime(line string) (note string, dated bool) {
	at := timeAtTheEnd.FindStringIndex(line)
	if at == nil {
		return strings.TrimSpace(line), false
	}
	return strings.TrimSpace(line[:at[0]]), true
}

// isChinese reports whether a text is a Chinese one, whatever names and terms in Latin letters are in it: a word counts
// as much as two Chinese characters, and the first one not at all.
func isChinese(text string) bool {
	chinese, latin, inWord := 0, 0, false
	for _, r := range text {
		if unicode.Is(unicode.Han, r) {
			chinese++
		}
		letter := unicode.Is(unicode.Latin, r)
		if letter && !inWord {
			latin++
		}
		inWord = letter
	}
	return chinese > 0 && chinese+2 >= 2*latin
}

func hasChinese(text string) bool {
	return strings.ContainsFunc(text, func(r rune) bool { return unicode.Is(unicode.Han, r) })
}

// language is the language of the platform's words beside these texts, when it is now (empty: none yet). Once there is
// one, it only changes when two thirds of the texts are in the other.
func language(now string, texts []string) string {
	chinese := 0
	for _, text := range texts {
		if isChinese(text) {
			chinese++
		}
	}
	all := len(texts)
	switch {
	case all == 0 && now != "":
	case now == "en" && 3*chinese >= 2*all, now == "" && 2*chinese > all:
		return "zh"
	case now == "", now == "zh" && 3*(all-chinese) >= 2*all:
		return "en"
	}
	return now
}
