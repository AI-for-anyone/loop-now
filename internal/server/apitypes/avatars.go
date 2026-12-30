package apitypes

import (
	"slices"

	"github.com/google/uuid"

	"loop-now/internal/server/store"
)

// AgentFace mirrors the AgentFace schema: one of the console's little monsters.
type AgentFace struct {
	Kind  string `json:"kind"`
	Color string `json:"color"`
}

// AgentFaceKinds and AgentFaceColors are what AgentFace takes: the lists of web/src/lib/avatar.ts.
var (
	AgentFaceKinds = []string{"ghost", "cat", "bear", "frog", "bunny", "cactus", "cyclops", "alien",
		"chick", "mushroom", "cloud", "urchin", "dragon", "drop", "penguin", "bull"}
	AgentFaceColors = []string{"coral", "amber", "lime", "mint", "sky", "blue", "violet", "pink", "sand", "slate"}
)

// Known reports whether the console has this monster.
func (f AgentFace) Known() bool {
	return slices.Contains(AgentFaceKinds, f.Kind) && slices.Contains(AgentFaceColors, f.Color)
}

// AgentAvatar mirrors the AgentAvatar schema.
type AgentAvatar struct {
	AgentID uuid.UUID           `json:"agentId"`
	Face    *AgentFace          `json:"face"`
	Picture *AgentAvatarPicture `json:"picture"`
}

// AgentAvatarPicture is AgentAvatar.picture.
type AgentAvatarPicture struct {
	Version string `json:"version"`
}

// AgentAvatarList mirrors the AgentAvatarList schema.
type AgentAvatarList struct {
	Avatars []AgentAvatar `json:"avatars"`
}

// AvatarPictureVersion is the version of a picture with this content (its SHA-256).
func AvatarPictureVersion(sha string) string { return sha[:16] }

// NewAgentAvatar converts a stored avatar.
func NewAgentAvatar(a store.AgentAvatar) AgentAvatar {
	out := AgentAvatar{AgentID: a.AgentID}
	if a.Kind != "" {
		out.Face = &AgentFace{Kind: a.Kind, Color: a.Color}
	}
	if a.BlobSHA != "" {
		out.Picture = &AgentAvatarPicture{Version: AvatarPictureVersion(a.BlobSHA)}
	}
	return out
}
