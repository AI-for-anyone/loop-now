package store

import (
	"strconv"
	"strings"
	"unicode/utf8"

	"loop-now/internal/server/apperr"
	"loop-now/internal/server/executor"
)

// PermissionReply carries a console answer through the same transaction as its Inbox reply.
type PermissionReply struct {
	Approve        bool
	Reason         string
	Via            string
	QuestionAnswer *executor.RuntimeQuestionAnswer
}

// QuestionReply checks a form against the stored questions. A plain reply addresses only the first question.
// The Inbox numbers options from one, while a console reason may give the runtime's option ID.
func QuestionReply(q *executor.RuntimeQuestion, answers []executor.RuntimeQuestionItemAnswer, text string, inbox bool) (*executor.RuntimeQuestionAnswer, error) {
	if q == nil || len(q.Questions) == 0 {
		return nil, apperr.Invalid("answers", "This request has no questions.")
	}
	if text = strings.TrimSpace(text); len(answers) == 0 && text != "" {
		first := q.Questions[0]
		a := executor.RuntimeQuestionItemAnswer{ID: first.ID, Other: text}
		for i, o := range first.Options {
			if text == o.Label || (inbox && text == strconv.Itoa(i+1)) || (!inbox && text == o.ID) {
				a.Selected, a.Other = []string{o.ID}, ""
				break
			}
		}
		answers = []executor.RuntimeQuestionItemAnswer{a}
	}
	items := make(map[string]executor.RuntimeQuestionItem, len(q.Questions))
	for _, item := range q.Questions {
		items[item.ID] = item
	}
	out := &executor.RuntimeQuestionAnswer{}
	for _, a := range answers {
		item, ok := items[a.ID]
		if !ok {
			return nil, apperr.Invalid("answers", "Unknown or repeated question ID.")
		}
		delete(items, a.ID)
		if !item.MultiSelect && len(a.Selected) > 1 {
			return nil, apperr.Invalid("answers", "Select at most one option for a single-choice question.")
		}
		options := make(map[string]bool, len(item.Options))
		for _, o := range item.Options {
			options[o.ID] = true
		}
		for _, id := range a.Selected {
			if !options[id] {
				return nil, apperr.Invalid("answers", "Unknown or repeated option ID.")
			}
			delete(options, id)
		}
		a.Other = strings.TrimSpace(a.Other)
		if a.Other != "" && !item.AllowOther {
			return nil, apperr.Invalid("answers", "This question does not allow free text.")
		}
		if utf8.RuneCountInString(a.Other) > 4000 {
			return nil, apperr.Invalid("answers", "Each free-text answer must be at most 4000 characters.")
		}
		if len(a.Selected) > 0 || a.Other != "" {
			out.Answers = append(out.Answers, a)
		}
	}
	if len(out.Answers) == 0 {
		return nil, apperr.Invalid("answers", "Select an option or write an answer.")
	}
	return out, nil
}

// inboxReply maps the two fixed Inbox options and a typed reply onto a request.
func (r PermissionRequest) inboxReply(optionID *string, text string) (PermissionReply, error) {
	reply := PermissionReply{Via: executor.AnsweredInbox}
	if optionID != nil && *optionID == PermissionOptionReject {
		return reply, nil
	}
	if r.Kind != executor.PermissionQuestion {
		if optionID != nil {
			reply.Approve = *optionID == PermissionOptionApprove
		} else {
			reply.Reason = text
		}
		return reply, nil
	}
	if text == "" {
		if len(r.Question.Questions) == 0 || len(r.Question.Questions[0].Options) == 0 {
			return reply, nil
		}
		text = "1"
	}
	answer, err := QuestionReply(r.Question, nil, text, true)
	reply.Approve, reply.QuestionAnswer = true, answer
	return reply, err
}
