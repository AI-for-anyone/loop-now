package relay

// The kinds of events this computer sends to the relay for the account's phones (the contract's event kind).
const (
	KindApprovalRequested = "approval_requested"
	KindQuestionAsked     = "question_asked"
	KindTaskFinished      = "task_finished"
	KindTaskBlocked       = "task_blocked"
	KindReplyFinished     = "reply_finished"
)

// NotificationSettings mirrors the NotificationSettings schema: the switch "Notify my phones" and which kinds of events
// it sends.
type NotificationSettings struct {
	Enabled           bool `json:"enabled"`
	ApprovalRequested bool `json:"approvalRequested"`
	QuestionAsked     bool `json:"questionAsked"`
	TaskFinished      bool `json:"taskFinished"`
	TaskBlocked       bool `json:"taskBlocked"`
	ReplyFinished     bool `json:"replyFinished"`
}

// DefaultNotify is what a computer sends until the person chooses: everything that needs them or ends a task, but not
// every finished reply.
var DefaultNotify = NotificationSettings{Enabled: true, ApprovalRequested: true, QuestionAsked: true, TaskFinished: true, TaskBlocked: true}

// Allows reports whether the switch is on and kind is chosen.
func (s NotificationSettings) Allows(kind string) bool {
	if !s.Enabled {
		return false
	}
	switch kind {
	case KindApprovalRequested:
		return s.ApprovalRequested
	case KindQuestionAsked:
		return s.QuestionAsked
	case KindTaskFinished:
		return s.TaskFinished
	case KindTaskBlocked:
		return s.TaskBlocked
	case KindReplyFinished:
		return s.ReplyFinished
	}
	return false
}

// Notify reads the notify settings: the person's choice, else DefaultNotify. They are kept across sign-outs.
func (a *Account) Notify() NotificationSettings {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.file.Notify != nil {
		return *a.file.Notify
	}
	return DefaultNotify
}

// SetNotify saves the notify settings.
func (a *Account) SetNotify(s NotificationSettings) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.file.Notify != nil && *a.file.Notify == s {
		return nil
	}
	prev := a.file.Notify
	a.file.Notify = &s
	if err := a.saveLocked(); err != nil {
		a.file.Notify = prev
		return err
	}
	return nil
}
