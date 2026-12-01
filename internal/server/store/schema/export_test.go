package schema

import (
	"context"
	"log/slog"

	"loop-now/internal/server/db"
)

// MigrateDownTo rolls the migrations back to version, so tests can check a migration's down part.
func MigrateDownTo(ctx context.Context, d *db.DB, logger *slog.Logger, version int64) error {
	p, err := provider(d, logger)
	if err != nil {
		return err
	}
	_, err = p.DownTo(ctx, version)
	return err
}
