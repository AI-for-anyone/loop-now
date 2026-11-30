package relay

// The kinds of events this computer sends to the relay for the account's phones (the contract's event kind).
const (
	KindApprovalRequested = "approval_requested"
	KindQuestionAsked     = "question_asked"
	KindTaskFinished      = "task_finished"
	KindTaskBlocked       = "task_blocked"
	KindReplyFinished     = "reply_finished"
)

// NotificationSettings mirrors the NotificationSettings schema: the switch "Notify my phones". While it is on, this
// computer sends every kind of event; each phone chooses at the relay which kinds it shows.
type NotificationSettings struct {
	Enabled bool `json:"enabled"`
}

// DefaultNotify is the setting until the person chooses: on (nothing is sent before signing in anyway).
var DefaultNotify = NotificationSettings{Enabled: true}

// Allows reports whether an event of kind is sent: the switch is on and the contract knows the kind.
func (s NotificationSettings) Allows(kind string) bool {
	if !s.Enabled {
		return false
	}
	switch kind {
	case KindApprovalRequested, KindQuestionAsked, KindTaskFinished, KindTaskBlocked, KindReplyFinished:
		return true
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
