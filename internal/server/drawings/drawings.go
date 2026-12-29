// Package drawings keeps the drawings of the projects: Excalidraw files in the folder "drawings" of a project's context
// folder, which people in the console, Agents and other programs change at the same time. The console's requests
// (httpapi) and the Agents' tools use the same Service.
package drawings

import (
	"encoding/json"
	"time"

	"github.com/google/uuid"
)

// The limits of one drawing (Context.limits.drawing); above them the Service returns apperr.TooLarge.
const (
	MaxBytes     int64 = 20 << 20 // its file, the pictures included
	MaxFileBytes int64 = 4 << 20  // one picture; the editor's own limit
	MaxElements        = 10_000   // without the deleted ones
)

// FileTypes are the content types of the pictures a drawing can have, those the editor takes.
var FileTypes = []string{"image/png", "image/jpeg", "image/svg+xml", "image/gif", "image/webp", "image/bmp", "image/x-icon", "image/avif", "image/jfif"}

// The kinds of Actor.
const (
	ActorPerson   = "person"
	ActorAgent    = "agent"
	ActorFile     = "file"
	ActorPlatform = "platform"
)

// Actor is who changed a drawing (the DrawingActor schema).
type Actor struct {
	Kind      string     `json:"kind"`
	AgentID   *uuid.UUID `json:"agentId"`
	AgentName *string    `json:"agentName"`
}

// Person is someone in the console.
func Person() Actor { return Actor{Kind: ActorPerson} }

// Agent is an Agent with its drawing tools.
func Agent(id uuid.UUID, name string) Actor {
	return Actor{Kind: ActorAgent, AgentID: &id, AgentName: &name}
}

// Platform is Loop Now itself, which keeps the progress drawings (internal/server/progress). Its changes keep no old
// versions, and an element somebody else changed stays that one's when the platform changes it too: what the platform
// does follows from what others did.
func Platform() Actor { return Actor{Kind: ActorPlatform} }

// Drawing is a drawing without its content (the Drawing schema).
type Drawing struct {
	ID           uuid.UUID `json:"id"`
	ProjectID    uuid.UUID `json:"projectId"`
	Name         string    `json:"name"`
	Path         string    `json:"path"`
	CreatedAt    time.Time `json:"createdAt"`
	UpdatedAt    time.Time `json:"updatedAt"`
	UpdatedBy    Actor     `json:"updatedBy"`
	ElementCount int       `json:"elementCount"`
	Readable     bool      `json:"readable"`
	Progress     bool      `json:"progress"`
}

// AppState are the settings kept with a drawing, by name (the DrawingAppState schema).
type AppState map[string]json.RawMessage

// Content is a drawing with everything in it except the pictures' bytes (the DrawingContent schema). An element is kept
// as the JSON the editor wrote (the DrawingElement schema).
type Content struct {
	Drawing         Drawing           `json:"drawing"`
	Revision        int64             `json:"revision"`
	Elements        []json.RawMessage `json:"elements"`
	DeletedElements []json.RawMessage `json:"deletedElements"`
	AppState        AppState          `json:"appState"`
	FileIDs         []string          `json:"fileIds"`
	// LastChanges says who changed each element last, by element id, the deleted ones included. It is not in the
	// drawing's file; an element that has not been changed since the file was first seen has none.
	LastChanges map[string]ElementChange `json:"-"`
	// Restored is the revision with which the drawing last went back to an old version; 0 when it never did.
	Restored int64 `json:"-"`

	scene *scene // the same as it is in memory, for Change.From
}

// ElementChange is the last change of one element. Revision is the drawing's after that change, so an Agent can tell
// what changed since it last looked.
type ElementChange struct {
	By       Actor
	At       time.Time
	Revision int64
}

// Input is what a new drawing is made of (the DrawingInput schema): empty, the copy of another one or a scene, the
// content of an .excalidraw file.
type Input struct {
	Name   string          `json:"name"`
	CopyOf *uuid.UUID      `json:"copyOf"`
	Scene  json.RawMessage `json:"scene"`
	// Progress makes it the project's progress drawing; the one it had, a deleted one, is an ordinary drawing from then on.
	Progress bool `json:"-"`
}

// Change is what to change in a drawing (the DrawingChanges schema): whole elements, a deleted one with isDeleted true,
// and settings; what is not in it stays. ClientID is the console's window, empty for an Agent.
type Change struct {
	ClientID string            `json:"clientId"`
	Elements []json.RawMessage `json:"elements"`
	AppState AppState          `json:"appState"`
	// From is what the drawing held when the change was made, for one who may not see what comes in between (an Agent).
	// When someone changed one of the change's elements since, nothing is changed, and Applied.Outdated names them. nil:
	// each element is taken that is newer than the one there.
	From *Content `json:"-"`
}

// Applied is what a change did (the DrawingRevision schema).
type Applied struct {
	Revision int64 `json:"revision"`
	// Outdated are the ids of the elements that were not taken because the drawing has a newer state of them.
	Outdated []string `json:"-"`
}

// File is a picture of a drawing. ID is what the elements that show it have as fileId.
type File struct {
	ID       string
	MimeType string
	Data     []byte
}

// Version is an old version of a drawing (the DrawingVersion schema).
type Version struct {
	ID           string    `json:"id"`
	UpdatedAt    time.Time `json:"updatedAt"`
	UpdatedBy    Actor     `json:"updatedBy"`
	ElementCount int       `json:"elementCount"`
}

// The events of the streams "drawings" (GET /drawings/events) and "drawing:<id>" (GET /drawings/{drawingId}/events).
const (
	EventSnapshot       = "snapshot"        // ListSnapshot; Snapshot in the stream of one drawing
	EventCreated        = "drawing.created" // Changed
	EventChanged        = "drawing.changed" // Changed
	EventRemoved        = "drawing.removed" // Removed
	EventContentChanged = "content.changed" // ContentChanged
	EventAgentsDrawing  = "agents.drawing"  // AgentsDrawing
)

// ListSnapshot mirrors the SseDrawingListSnapshot schema.
type ListSnapshot struct {
	Drawings []Drawing `json:"drawings"`
}

// Snapshot mirrors the SseDrawingSnapshot schema.
type Snapshot struct {
	Drawing       Drawing `json:"drawing"`
	Revision      int64   `json:"revision"`
	AgentsDrawing []Actor `json:"agentsDrawing,omitempty"` // as in AgentsDrawing
}

// AgentsDrawing mirrors the SseDrawingAgents schema: the Agents drawing in a drawing now, the one that began first at
// the front; an empty list, never nil, when nobody draws any more.
type AgentsDrawing struct {
	Agents []Actor `json:"agents"`
}

// Changed mirrors the SseDrawingCreated and SseDrawingChanged schemas.
type Changed struct {
	Drawing Drawing `json:"drawing"`
}

// Removed mirrors the SseDrawingRemoved schema.
type Removed struct {
	DrawingID uuid.UUID `json:"drawingId"`
	ProjectID uuid.UUID `json:"projectId"`
}

// ContentChanged mirrors the SseDrawingContentChanged schema. Elements is nil when they are more than MaxEventBytes, and
// an empty list when only settings changed; AppState is nil when no setting changed.
type ContentChanged struct {
	Revision          int64             `json:"revision"`
	ClientID          *string           `json:"clientId"`
	By                Actor             `json:"by"`
	RestoredVersionID *string           `json:"restoredVersionId"`
	Elements          []json.RawMessage `json:"elements"`
	AppState          AppState          `json:"appState"`
}

// MaxEventBytes is how much JSON the elements of one ContentChanged may be; a window asks for the drawing again instead.
const MaxEventBytes = 1 << 20
