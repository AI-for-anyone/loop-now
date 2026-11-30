package tunnel

import (
	"context"
	"net/http"
	"time"

	"loop-now/internal/server/apperr"
	"loop-now/internal/server/relay"
)

// How long the account's computers are kept: served without asking the relay while fresh, and still served when the
// relay fails while not stale.
const (
	DefaultHostsFresh = 20 * time.Second
	hostsStale        = 5 * time.Minute
	relayCallTimeout  = 10 * time.Second
)

// ListedHost mirrors the RelayHost schema: one of the account's computers.
type ListedHost struct {
	ID string `json:"id"`
	// Name is nil when the computer never sent one; this computer's is its own name here.
	Name       *string    `json:"name"`
	Hostname   string     `json:"hostname"`
	URL        string     `json:"url"`
	Online     bool       `json:"online"`
	LastSeenAt *time.Time `json:"lastSeenAt"`
	// Self marks this computer.
	Self bool `json:"self"`
	// OpenURL opens the computer for the signed-in account, through the relay's page.
	OpenURL string `json:"openUrl"`
}

type hostsCache struct {
	cred string
	list []ListedHost
	at   time.Time
}

// ForgetHosts drops the cached list of the account's computers (after the account or a name changed).
func (m *Manager) ForgetHosts() {
	m.hostsMu.Lock()
	m.hosts = nil
	m.hostsMu.Unlock()
}

// Hosts lists the Loop Now account's computers, this one marked Self, oldest first; empty when signed out. The list
// is cached for a few seconds; when the relay fails, a list from the last minutes is served instead. A credential the
// relay refuses signs this computer out.
func (m *Manager) Hosts(ctx context.Context) ([]ListedHost, error) {
	cred := m.Account.Credential()
	if cred == "" {
		return []ListedHost{}, nil
	}
	fresh := m.HostsFresh
	if fresh <= 0 {
		fresh = DefaultHostsFresh
	}
	m.hostsMu.Lock()
	c := m.hosts
	m.hostsMu.Unlock()
	if c != nil && c.cred == cred && time.Since(c.at) < fresh {
		return c.list, nil
	}
	ctx, cancel := context.WithTimeout(ctx, relayCallTimeout)
	defer cancel()
	got, err := m.Client.ListHosts(ctx, cred)
	if err != nil {
		if relay.Code(err) == relay.CodeUnauthorized {
			m.Account.Forget(cred)
			m.ForgetHosts()
			return []ListedHost{}, nil
		}
		if c != nil && c.cred == cred && time.Since(c.at) < hostsStale {
			m.log().Warn("the relay could not list the account's computers; showing the last list", "err", err)
			return c.list, nil
		}
		return nil, &apperr.Error{Status: http.StatusBadGateway, Code: apperr.CodeRelayFailed, Message: "Could not list the Loop Now account's computers: " + err.Error()}
	}
	selfID, _ := m.Account.Host()
	list := make([]ListedHost, 0, len(got.Hosts))
	for _, h := range got.Hosts {
		self := selfID != "" && h.ID == selfID
		name := h.Name
		if self {
			m.syncName(ctx, cred, h.ID, h.Name)
			name = m.Account.Name()
		}
		var named *string
		if name != "" {
			named = &name
		}
		list = append(list, ListedHost{ID: h.ID, Name: named, Hostname: h.Hostname, URL: h.URL, Online: h.Online != nil && *h.Online,
			LastSeenAt: h.LastSeenAt, Self: self, OpenURL: m.Client.OpenURL(h.ID)})
	}
	m.hostsMu.Lock()
	m.hosts = &hostsCache{cred: cred, list: list, at: time.Now()}
	m.hostsMu.Unlock()
	return list, nil
}

// syncName renames this computer at the relay when the relay calls it something else than its name here, and returns
// the name the relay has now. A failure is only logged: the name is sent again at the next bring-up or list.
func (m *Manager) syncName(ctx context.Context, cred, hostID, relayName string) string {
	name := m.Account.Name()
	m.hostsMu.Lock()
	sent := m.sentName
	m.hostsMu.Unlock()
	if name == "" || name == relayName || name == sent {
		return relayName
	}
	h, err := m.Client.UpdateHost(ctx, cred, hostID, name)
	if err != nil {
		if relay.Code(err) == relay.CodeUnauthorized {
			m.Account.Forget(cred)
		}
		m.log().Warn("could not tell the relay this computer's name; trying again later", "err", err)
		return relayName
	}
	m.hostsMu.Lock()
	m.sentName = name
	m.hostsMu.Unlock()
	m.log().Info("renamed this computer at the relay", "hostId", hostID)
	return h.Name
}

// Computer reports this computer's name.
func (m *Manager) Computer() relay.Computer { return m.Account.Computer() }

// SetComputerName gives this computer a name (empty: back to the default) and tells the relay at once when this
// computer is registered there; when the relay cannot be told now, it is told at the next bring-up or list.
func (m *Manager) SetComputerName(ctx context.Context, name string) (relay.Computer, error) {
	if err := m.Account.SetName(name); err != nil {
		return relay.Computer{}, err
	}
	m.hostsMu.Lock()
	m.sentName = ""
	m.hosts = nil
	m.hostsMu.Unlock()
	cred := m.Account.Credential()
	if hostID, _ := m.Account.Host(); cred != "" && hostID != "" {
		ctx, cancel := context.WithTimeout(ctx, relayCallTimeout)
		defer cancel()
		m.syncName(ctx, cred, hostID, "")
	}
	return m.Account.Computer(), nil
}

// OpenLink is the page that opens this computer for its Loop Now account (https://loop-now.app/open/{id}) while it is
// signed in and has a tunnel address; empty otherwise.
func (m *Manager) OpenLink() string {
	id, _ := m.Account.Host()
	if id == "" || m.Account.Credential() == "" {
		return ""
	}
	return m.Client.OpenURL(id)
}

// RelaySecret is the secret the relay signs its calls to this computer with; empty before it gave one.
func (m *Manager) RelaySecret() string { return m.Account.RelaySecret() }

// NotificationSettings reads what this computer tells the account's phones.
func (m *Manager) NotificationSettings() relay.NotificationSettings { return m.Account.Notify() }

// SetNotificationSettings saves what this computer tells the account's phones.
func (m *Manager) SetNotificationSettings(s relay.NotificationSettings) (relay.NotificationSettings, error) {
	if err := m.Account.SetNotify(s); err != nil {
		return relay.NotificationSettings{}, err
	}
	return m.Account.Notify(), nil
}
