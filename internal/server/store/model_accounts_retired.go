package store

import (
	"context"

	"loop-now/internal/server/db"
)

// RetiredModelAccounts is how much migration 26 removed when Pi became a CLI the person installs: the project model
// accounts, the Agents' own model keys and logins, and the models.json text (0 or 1).
type RetiredModelAccounts struct {
	ProjectAccounts, AgentKeys, AgentLogins, ModelsJSON int64
}

// TakeRetiredModelAccounts returns what migration 26 removed and forgets it, so it is reported once; ok is false when
// there is nothing to report (a later start, or a database created after the migration).
func (s *Store) TakeRetiredModelAccounts(ctx context.Context) (out RetiredModelAccounts, ok bool, err error) {
	err = s.inTx(ctx, func(tx *db.Tx) error {
		e := tx.QueryRow(ctx, `SELECT project_accounts,agent_keys,agent_logins,models_json FROM model_accounts_retired WHERE singleton=1`).
			Scan(&out.ProjectAccounts, &out.AgentKeys, &out.AgentLogins, &out.ModelsJSON)
		if e == db.ErrNoRows {
			return nil
		}
		if e != nil {
			return e
		}
		ok = true
		_, e = tx.Exec(ctx, `DELETE FROM model_accounts_retired`)
		return e
	})
	return out, ok, err
}
