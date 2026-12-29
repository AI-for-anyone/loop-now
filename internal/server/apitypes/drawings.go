package apitypes

import (
	"encoding/json"

	"github.com/google/uuid"
)

// DrawingActionRequest mirrors the DrawingActionRequest schema (Agent API).
type DrawingActionRequest struct {
	Tool       string          `json:"tool"`
	Input      json.RawMessage `json:"input"`
	ToolCallID string          `json:"toolCallId,omitempty"`
}

// DrawingActionResult mirrors the DrawingActionResult schema (Agent API).
type DrawingActionResult struct {
	Content []DrawingActionContent `json:"content"`
	IsError bool                   `json:"isError"`
}

// DrawingActionContent mirrors the DrawingActionContent schema (Agent API): text, or an image.
type DrawingActionContent struct {
	Type     string `json:"type"`
	Text     string `json:"text,omitempty"`
	Data     string `json:"data,omitempty"`
	MimeType string `json:"mimeType,omitempty"`
}

// ToolDrawing mirrors the ToolDrawing schema: what a call of a drawing tool was about, and what it did.
type ToolDrawing struct {
	Tool      string     `json:"tool"`
	DrawingID *uuid.UUID `json:"drawingId"`
	Name      *string    `json:"name"`
	Count     *int       `json:"count"`
}
