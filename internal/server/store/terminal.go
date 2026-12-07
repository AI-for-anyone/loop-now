package store

import (
	"context"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/db"
)

// TerminalUsageKeep is how long the terminal usage record keeps an entry.
const TerminalUsageKeep = 30 * 24 * time.Hour

// GetTerminalEnabled reads the saved terminal switch.
func (s *Store) GetTerminalEnabled(ctx context.Context) (bool, error) {
	var on bool
	err := s.Pool.QueryRow(ctx, `SELECT enabled FROM terminal_settings WHERE singleton`).Scan(&on)
	return on, err
}

// PutTerminalEnabled saves the terminal switch.
func (s *Store) PutTerminalEnabled(ctx context.Context, on bool) error {
	_, err := s.Pool.Exec(ctx, `UPDATE terminal_settings SET enabled = $1, updated_at = now() WHERE singleton`, on)
	return err
}

// TerminalUsage is one entry of the terminal usage record (the TerminalUsageEvent schema). The By fields are empty
// for things nobody did (a terminal that ended by itself).
type TerminalUsage struct {
	ID             uuid.UUID
	At             time.Time
	Kind           string
	ByKind         *string
	ByDeviceID     *uuid.UUID
	ByDeviceName   *string
	TerminalID     *uuid.UUID
	TerminalNumber *int
	DeviceID       *uuid.UUID
	DeviceName     *string
	EndReason      *string
}

const terminalUsageColumns = `id, at, kind, by_kind, by_device_id, by_device_name, terminal_id, terminal_number, device_id, device_name, end_reason`

// AddTerminalUsage records an entry (its ID is made here when zero) and deletes the entries older than keepSince.
func (s *Store) AddTerminalUsage(ctx context.Context, u TerminalUsage, keepSince time.Time) error {
	if u.ID == uuid.Nil {
		u.ID = uuid.Must(uuid.NewV7())
	}
	return s.inTx(ctx, func(tx *db.Tx) error {
		if _, err := tx.Exec(ctx, `DELETE FROM terminal_usage WHERE at < $1`, keepSince); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `INSERT INTO terminal_usage (`+terminalUsageColumns+`) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
			u.ID, u.At, u.Kind, u.ByKind, u.ByDeviceID, u.ByDeviceName, u.TerminalID, u.TerminalNumber, u.DeviceID, u.DeviceName, u.EndReason)
		return err
	})
}

// PruneTerminalUsage deletes the entries older than before and reports how many went. The server calls it at start and
// in its daily maintenance, so old entries go even when nothing new is recorded.
func (s *Store) PruneTerminalUsage(ctx context.Context, before time.Time) (int64, error) {
	n, err := s.Pool.Exec(ctx, `DELETE FROM terminal_usage WHERE at < $1`, before)
	if err != nil {
		return 0, err
	}
	return n.RowsAffected(), nil
}

// ListTerminalUsage lists the entries since keepSince, the newest first, at most limit.
func (s *Store) ListTerminalUsage(ctx context.Context, keepSince time.Time, limit int) ([]TerminalUsage, error) {
	rows, err := s.Pool.Query(ctx, `SELECT `+terminalUsageColumns+` FROM terminal_usage WHERE at >= $1 ORDER BY at DESC, id DESC LIMIT $2`, keepSince, limit)
	if err != nil {
		return nil, err
	}
	return db.CollectRows(rows, func(r db.CollectableRow) (TerminalUsage, error) {
		var u TerminalUsage
		var number *int64
		err := r.Scan(&u.ID, &u.At, &u.Kind, &u.ByKind, &u.ByDeviceID, &u.ByDeviceName, &u.TerminalID, &number, &u.DeviceID, &u.DeviceName, &u.EndReason)
		u.TerminalNumber = intPtr(number)
		return u, err
	})
}
