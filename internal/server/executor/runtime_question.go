package executor

import "strings"

// RuntimeQuestion is one form. Question and option IDs are the runtime's wire values.
type RuntimeQuestion struct {
	Questions []RuntimeQuestionItem `json:"questions"`
}

type RuntimeQuestionItem struct {
	ID          string                  `json:"id"`
	Question    string                  `json:"question"`
	MultiSelect bool                    `json:"multiSelect"`
	AllowOther  bool                    `json:"allowOther"`
	Options     []RuntimeQuestionOption `json:"options"`
}

type RuntimeQuestionOption struct {
	ID    string `json:"id"`
	Label string `json:"label"`
}

type RuntimeQuestionAnswer struct {
	Answers []RuntimeQuestionItemAnswer `json:"answers"`
}

type RuntimeQuestionItemAnswer struct {
	ID       string   `json:"id"`
	Selected []string `json:"selected,omitempty"`
	Other    string   `json:"other,omitempty"`
}

func (q *RuntimeQuestion) Title() string {
	if q != nil && len(q.Questions) > 0 {
		if title := strings.TrimSpace(q.Questions[0].Question); title != "" {
			return title
		}
	}
	return "Question"
}
