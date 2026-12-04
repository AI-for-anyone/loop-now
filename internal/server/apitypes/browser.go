package apitypes

import (
	"encoding/json"
	"time"

	"github.com/google/uuid"
)

// BrowserState mirrors the BrowserState schema.
type BrowserState struct {
	Extension  BrowserExtension   `json:"extension"`
	StoreURL   *string            `json:"storeUrl"`
	NativeHost BrowserNativeHost  `json:"nativeHost"`
	Folder     *string            `json:"folder"`
	Agents     []BrowserAgent     `json:"agents"`
	Tabs       []BrowserTab       `json:"tabs"`
	SiteGrants []BrowserSiteGrant `json:"siteGrants"`
}

// BrowserExtension mirrors the BrowserExtension schema.
type BrowserExtension struct {
	Connected      bool       `json:"connected"`
	Version        *string    `json:"version"`
	BundledVersion *string    `json:"bundledVersion"`
	Chrome         *string    `json:"chrome"`
	ConnectedAt    *time.Time `json:"connectedAt"`
	Source         *string    `json:"source"`
}

// BrowserNativeHost mirrors the BrowserNativeHost schema.
type BrowserNativeHost struct {
	Installed bool     `json:"installed"`
	Browsers  []string `json:"browsers"`
}

// BrowserPairingCode mirrors the BrowserPairingCode schema.
type BrowserPairingCode struct {
	Code      string    `json:"code"`
	Server    string    `json:"server"`
	ExpiresAt time.Time `json:"expiresAt"`
}

// BrowserAgent mirrors the BrowserAgent schema.
type BrowserAgent struct {
	AgentID   uuid.UUID  `json:"agentId"`
	ProjectID *uuid.UUID `json:"projectId"`
	Name      string     `json:"name"`
	Runtime   string     `json:"runtime"`
}

// BrowserTab mirrors the BrowserTab schema.
type BrowserTab struct {
	TabID      int        `json:"tabId"`
	Title      string     `json:"title"`
	URL        string     `json:"url"`
	AgentID    uuid.UUID  `json:"agentId"`
	AgentName  string     `json:"agentName"`
	TaskID     *uuid.UUID `json:"taskId"`
	TaskNumber *int64     `json:"taskNumber"`
	OpenedAt   time.Time  `json:"openedAt"`
	HandedOver bool       `json:"handedOver"`
}

// BrowserSiteGrant mirrors the BrowserSiteGrant schema.
type BrowserSiteGrant struct {
	ID        uuid.UUID `json:"id"`
	AgentID   uuid.UUID `json:"agentId"`
	AgentName string    `json:"agentName"`
	Site      string    `json:"site"`
	CreatedAt time.Time `json:"createdAt"`
}

// BrowserActionRequest mirrors the BrowserActionRequest schema (Agent API).
type BrowserActionRequest struct {
	Tool       string          `json:"tool"`
	Input      json.RawMessage `json:"input"`
	ToolCallID string          `json:"toolCallId,omitempty"`
}

// BrowserActionResult mirrors the BrowserActionResult schema (Agent API).
type BrowserActionResult struct {
	Content []BrowserActionContent `json:"content"`
	IsError bool                   `json:"isError"`
	// Code names an answer that has a name of its own (BrowserNoWindow); empty otherwise.
	Code string `json:"code,omitempty"`
}

// BrowserNoWindow is BrowserActionResult.Code when Chrome has no window open: Loop Now never opens one itself.
const BrowserNoWindow = "browser_no_window"

// BrowserActionContent mirrors the BrowserActionContent schema (Agent API): text, or an image.
type BrowserActionContent struct {
	Type     string `json:"type"`
	Text     string `json:"text,omitempty"`
	Data     string `json:"data,omitempty"`
	MimeType string `json:"mimeType,omitempty"`
}
