package store_test

import (
	"context"
	"fmt"
	"testing"
	"time"

	"loop-now/internal/server/store"

	"github.com/google/uuid"
)

func TestProjectCredentialDeletionPurgesWholeOwnerAtomically(t *testing.T) {
	for _, withAgent := range []bool{false, true} {
		t.Run(fmt.Sprint(withAgent), func(t *testing.T) {
			e := projectMigrationFixture(t)
			ctx := context.Background()
			if err := e.s.Migrate(ctx, quietLogger()); err != nil {
				t.Fatal(err)
			}
			var org uuid.UUID
			if err := e.s.Pool.QueryRow(ctx, `SELECT organization_id FROM projects WHERE id=$1`, e.project).Scan(&org); err != nil {
				t.Fatal(err)
			}
			p, err := e.s.CreateProject(ctx, org, "To be deleted")
			if err != nil {
				t.Fatal(err)
			}
			var agent uuid.UUID
			if withAgent {
				a, err := e.s.CreateAgent(ctx, store.ProjectScope(p.ID), "Owned Agent", "openai", "fixture", "")
				if err != nil {
					t.Fatal(err)
				}
				agent = a.ID
			}
			write := projectCLIWrite(t, "GH_TOKEN", "synthetic-delete-key")
			defer clear(write.Secret)
			create := func(project uuid.UUID, name string) store.ProjectCredentialRecord {
				r, err := e.s.CreateProjectCredential(ctx, project, "cli", "gh", name, write)
				if err != nil {
					t.Fatal(err)
				}
				return r
			}
			current := create(p.ID, "Current and history")
			if _, err = e.s.MutateProjectCredential(ctx, p.ID, current.View.ID, 1, nil, &write, false); err != nil {
				t.Fatal(err)
			}
			// Accounts deleted before account deletion wiped their versions still
			// hold secrets; the project purge must cover them too.
			removed := create(p.ID, "Deleted earlier")
			mustExec(t, e.s, `UPDATE project_credential_accounts SET deleted_at=now() WHERE id=$1`, removed.View.ID)
			cli := create(p.ID, "Deleted with history")
			cli, err = e.s.MutateProjectCredential(ctx, p.ID, cli.View.ID, 1, nil, &write, false)
			if err != nil {
				t.Fatal(err)
			}
			mustExec(t, e.s, `UPDATE project_credential_accounts SET deleted_at=now() WHERE id=$1`, cli.View.ID)
			otherCLI := create(e.project, "Other project CLI")
			// A GitHub login waiting for the person: the purge cancels it, and a late result saves nothing.
			env := projectMigrationEnv{e.s, e.templates, p.ID}
			op := githubOperation(t, env, nil, time.Now().Add(time.Minute))
			if _, err = e.s.SetProjectGitHubAuthorization(ctx, p.ID, op.ID, "https://github.com/login/device", "ABCD-1234", op.ExpiresAt); err != nil {
				t.Fatal(err)
			}
			if withAgent {
				// Shadowed legacy credentials are a separate project-owned inventory.
				mustExec(t, e.s, `INSERT INTO project_credential_legacy_rows(id,project_id,source_agent_id,secret,field_names,env_names,file_paths,updated_at)VALUES($1,$2,$3,$4,'[]','[]','[]',now())`, uuid.New(), p.ID, agent, write.Secret)
			}
			counts := func() []int {
				out := make([]int, 5)
				queries := []string{
					`SELECT count(*) FROM project_cli_versions v JOIN project_credential_accounts a ON a.id=v.account_id WHERE a.project_id=$1 AND octet_length(v.secret)>0`,
					`SELECT count(*) FROM project_credential_legacy_rows WHERE project_id=$1 AND octet_length(secret)>0`,
					`SELECT count(*) FROM project_credential_accounts WHERE project_id=$1 AND current_cli_version_id IS NOT NULL`,
					`SELECT count(*) FROM project_cli_auth_operations WHERE project_id=$1 AND (status IN('pending','awaiting_authorization') OR authorization_url IS NOT NULL OR user_code IS NOT NULL)`,
					`SELECT count(*) FROM project_cli_versions v JOIN project_credential_accounts a ON a.id=v.account_id WHERE a.project_id=$1`,
				}
				for i, q := range queries {
					if err := e.s.Pool.QueryRow(ctx, q, p.ID).Scan(&out[i]); err != nil {
						t.Fatal(err)
					}
				}
				return out
			}
			before := counts()
			if before[0] != 5 || before[3] != 1 {
				t.Fatal("incomplete deletion fixture", before)
			}
			// Failure at the last project write rolls back all prior purges and URL changes.
			mustExec(t, e.s, `CREATE TRIGGER reject_project_delete BEFORE UPDATE ON projects WHEN NEW.deleted_at IS NOT NULL BEGIN SELECT RAISE(ABORT, 'injected delete rollback'); END`)
			if _, err = e.s.DeleteProject(ctx, p.ID); err == nil {
				t.Fatal("injected failure committed")
			}
			if after := counts(); fmt.Sprint(after) != fmt.Sprint(before) {
				t.Fatal("rollback lost owner secrets/operations", before, after)
			}
			if _, err = e.s.GetProject(ctx, p.ID); err != nil {
				t.Fatal("rollback deleted owner", err)
			}
			mustExec(t, e.s, `DROP TRIGGER reject_project_delete`)
			ids, err := e.s.DeleteProject(ctx, p.ID)
			if err != nil {
				t.Fatal(err)
			}
			if len(ids) != map[bool]int{false: 0, true: 1}[withAgent] {
				t.Fatal("wrong Agent deletion scope")
			}
			for _, n := range counts() {
				if n != 0 {
					t.Fatal("project deletion retained secrets/pointers/active URL", counts())
				}
			}
			if _, _, err = e.s.GetProjectCLIVersion(ctx, otherCLI.View.ID, *otherCLI.View.CurrentVersionID); err != nil {
				t.Fatal("deleted other CLI owner", err)
			}
			terminal, saved, err := e.s.CompleteProjectCLIAuthOperation(ctx, p.ID, op.ID, githubWrite(env, "1", "alice", "synthetic-late", nil))
			if err != nil || saved != nil || terminal.Status != "cancelled" || terminal.AuthorizationURL != nil || terminal.UserCode != nil || counts()[4] != 0 {
				t.Fatal("late login saved/revived deleted project", err)
			}
			var tombstones int
			if err = e.s.Pool.QueryRow(ctx, `SELECT count(*) FROM project_credential_accounts WHERE project_id=$1 AND deleted_at IS NOT NULL`, p.ID).Scan(&tombstones); err != nil || tombstones != 3 {
				t.Fatal("lost account history", err, tombstones)
			}
		})
	}
}
