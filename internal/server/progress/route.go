package progress

import (
	"context"
	"encoding/json"

	"loop-now/internal/server/drawinghelper"
)

// RouteWith lets the drawing program bend the arrows (Service.Route): it does with them what the editor does when
// someone moves what they are tied to.
func RouteWith(h *drawinghelper.Helper) func(ctx context.Context, all []json.RawMessage, arrows []string) ([]json.RawMessage, error) {
	return func(ctx context.Context, all []json.RawMessage, arrows []string) ([]json.RawMessage, error) {
		updates := make([]json.RawMessage, len(arrows))
		for i, id := range arrows {
			updates[i], _ = json.Marshal(map[string]string{"id": id})
		}
		c, err := h.Update(ctx, all, updates)
		return c.Changed, err
	}
}
