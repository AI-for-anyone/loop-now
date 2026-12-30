package inbox

import (
	"context"
	"strings"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/auth"
	"loop-now/internal/server/store"
)

// permissionQuestionTTL: a permission question does not expire while its request is pending; it closes with it.
const permissionQuestionTTL = 10 * 365 * 24 * time.Hour

// AskPermission asks the console about permission request requestID, as a question from the Agent that asks (from: its
// party; for a task step, the task instance, so the question belongs to the task and its node): Approve or Reject, where a
// typed reply answers a runtime question or rejects an action with a reason. Its answer does not remind the Agent. It is
// never the task node's own question (a step may ask one of those besides).
func (s *Service) AskPermission(ctx context.Context, from store.Party, requestID uuid.UUID, text string) (uuid.UUID, error) {
	p := auth.Principal{Kind: auth.KindAgent, ID: from.ID}
	msg := store.NewInboxMessage{ID: uuid.Must(uuid.NewV7()), From: from, To: store.ConsoleParty, Text: text}
	q, err := s.questionDeliver(ctx, p, msg, QuestionInput{Options: []string{"Approve", "Reject"}, ExpiresIn: permissionQuestionTTL, Permission: &requestID})
	return q.ID, err
}

// AnswerPermission answers a permission question as the console would from the Inbox: Approve, or Reject with the
// reason as a typed reply (none: the Reject option).
func (s *Service) AnswerPermission(ctx context.Context, questionID uuid.UUID, reply store.PermissionReply) error {
	in, text := QuestionInput{permissionReply: &reply}, ""
	switch reason := strings.TrimSpace(reply.Reason); {
	case reply.Approve:
		opt := store.PermissionOptionApprove
		in.OptionID = &opt
	case reason != "":
		text = reason
	default:
		opt := store.PermissionOptionReject
		in.OptionID = &opt
	}
	_, err := s.Reply(ctx, auth.Principal{Kind: auth.KindConsole}, questionID, text, "", in)
	return err
}
