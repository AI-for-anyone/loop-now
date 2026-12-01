package store_test

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/google/uuid"
	"loop-now/internal/server/apperr"
	cm "loop-now/internal/server/credentialmodel"
	"loop-now/internal/server/store"
	"loop-now/internal/testutil/sqlitetest"
)

type projectAuthFixture struct {
	s                  *store.Store
	ctx                context.Context
	env                projectMigrationEnv
	project            store.Project
	outside            store.ProjectCredentialRecord
	agents             []store.Agent
	pending, completed []cm.CLIAuthOperation
	accounts           []uuid.UUID
}

// seedProjectAuth makes a project with two Agents, each with its own GitHub account logged in twice (two versions)
// and a third login waiting for the person; one more account lives in another project.
func seedProjectAuth(t *testing.T) projectAuthFixture {
	t.Helper()
	s := sqlitetest.NewStore(t)
	ctx := context.Background()
	dc, err := s.EnsureDefaults(ctx, "Default organization", "Default project")
	if err != nil {
		t.Fatal(err)
	}
	p, err := s.CreateProject(ctx, dc.Organization.ID, "Auth purge project")
	if err != nil {
		t.Fatal(err)
	}
	f := projectAuthFixture{s: s, ctx: ctx, env: projectMigrationEnv{s, nil, p.ID}, project: p}
	f.outside, err = s.CreateProjectCredential(ctx, dc.Project.ID, "cli", "gh", "Outside", projectCLIWrite(t, "GH_TOKEN", "synthetic-outside"))
	if err != nil {
		t.Fatal(err)
	}
	for i, name := range []string{"Account one", "Account two"} {
		a, err := s.CreateAgent(ctx, store.ProjectScope(p.ID), name, "openai", "fixture", "")
		if err != nil {
			t.Fatal(err)
		}
		if err = s.AddAgentCLI(ctx, a.ID, "gh"); err != nil {
			t.Fatal(err)
		}
		user, login := fmt.Sprint(101+i), fmt.Sprintf("user-%d", i+1)
		code := func(n int) string { return fmt.Sprintf("ABCD-%d%03d", i+1, n) }
		authorize := func(op cm.CLIAuthOperation, n int) cm.CLIAuthOperation {
			t.Helper()
			op, err := s.SetProjectGitHubAuthorization(ctx, p.ID, op.ID, "https://github.com/login/device", code(n), op.ExpiresAt)
			if err != nil || op.Status != "awaiting_authorization" {
				t.Fatal("authorization not published", err)
			}
			return op
		}
		first := authorize(githubOperation(t, f.env, nil, time.Now().Add(time.Minute)), 1)
		_, account, err := s.CompleteProjectCLIAuthOperation(ctx, p.ID, first.ID, githubWrite(f.env, user, login, "synthetic-account-A", nil))
		if err != nil || account == nil {
			t.Fatal("first login", err)
		}
		second := authorize(githubOperation(t, f.env, &account.View, time.Now().Add(time.Minute)), 2)
		ended, account, err := s.CompleteProjectCLIAuthOperation(ctx, p.ID, second.ID, githubWrite(f.env, user, login, "synthetic-account-B", nil))
		if err != nil || account == nil || ended.Status != "succeeded" {
			t.Fatal("second login", err)
		}
		pending := authorize(githubOperation(t, f.env, &account.View, time.Now().Add(time.Minute)), 3)
		f.accounts = append(f.accounts, account.View.ID)
		f.agents = append(f.agents, a)
		f.pending = append(f.pending, pending)
		f.completed = append(f.completed, ended)
	}
	if _, err = s.SetProjectManager(ctx, p.ID, f.agents[0].ID); err != nil {
		t.Fatal(err)
	}
	return f
}

func assertProjectAuthRetained(t *testing.T, f projectAuthFixture) {
	t.Helper()
	for i, a := range f.agents {
		if projectVersionCount(t, f, f.accounts[i]) != 2 {
			t.Fatal("refused/rolled-back deletion changed versions")
		}
		if r, err := f.s.GetProjectCredential(f.ctx, f.project.ID, f.accounts[i]); err != nil || r.View.CurrentVersionID == nil || r.View.DeletedAt != nil {
			t.Fatal("pointer changed", err)
		}
		op, err := f.s.GetProjectCLIAuthOperation(f.ctx, f.project.ID, f.pending[i].ID)
		if err != nil || op.Status != "awaiting_authorization" || op.AuthorizationURL == nil || op.UserCode == nil || op.CompletedAt != nil {
			t.Fatal("operation changed before commit", err)
		}
		if _, err = f.s.GetAgent(f.ctx, a.ID); err != nil {
			t.Fatal("Agent was soft-deleted", err)
		}
	}
}

func TestProjectAuthPurge(t *testing.T) {
	t.Run("multi-agent-all-account-versions-and-late-complete", func(t *testing.T) {
		f := seedProjectAuth(t)
		ids, err := f.s.DeleteProject(f.ctx, f.project.ID)
		if err != nil || len(ids) != 2 {
			t.Fatal(err)
		}
		for i, a := range f.agents {
			if projectVersionCount(t, f, f.accounts[i]) != 0 {
				t.Fatal("project retained account credential")
			}
			var hasPointer bool
			if err := f.s.Pool.QueryRow(f.ctx, `SELECT current_cli_version_id IS NOT NULL FROM project_credential_accounts WHERE id=$1`, f.accounts[i]).Scan(&hasPointer); err != nil || hasPointer {
				t.Fatal("project retained pointer", err)
			}
			credentials, err := f.s.ListCredentials(f.ctx, a.ID)
			if err != nil || len(credentials) != 0 {
				t.Fatal("project retained legacy credentials", err)
			}
			op := f.pending[i]
			err = f.s.Pool.QueryRow(f.ctx, `SELECT status,authorization_url,user_code,completed_at FROM project_cli_auth_operations WHERE id=$1`, op.ID).Scan(&op.Status, &op.AuthorizationURL, &op.UserCode, &op.CompletedAt)
			if err != nil || op.Status != "cancelled" || op.AuthorizationURL != nil || op.UserCode != nil || op.CompletedAt == nil {
				t.Fatal("project retained active authorization", err)
			}
			late, v, err := f.s.CompleteProjectCLIAuthOperation(f.ctx, f.project.ID, op.ID, githubWrite(f.env, fmt.Sprint(101+i), fmt.Sprintf("user-%d", i+1), "late", nil))
			if err != nil || v != nil || late.Status != "cancelled" || projectVersionCount(t, f, f.accounts[i]) != 0 {
				t.Fatal("late completion saved/resurrected deleted account", err)
			}
			ended := f.completed[i]
			err = f.s.Pool.QueryRow(f.ctx, `SELECT status FROM project_cli_auth_operations WHERE id=$1`, ended.ID).Scan(&ended.Status)
			if err != nil || ended.Status != "succeeded" {
				t.Fatal("terminal operation history changed", err)
			}
		}
		if _, _, err = f.s.GetProjectCLIVersion(f.ctx, f.outside.View.ID, *f.outside.View.CurrentVersionID); err != nil {
			t.Fatal("outside project account purged", err)
		}
	})
	t.Run("last-project-write-failure-rolls-back-every-purge", func(t *testing.T) {
		f := seedProjectAuth(t)
		if _, err := f.s.Pool.Exec(f.ctx, `CREATE TRIGGER reject_auth_project_delete BEFORE UPDATE ON projects WHEN NEW.deleted_at IS NOT NULL
			BEGIN SELECT RAISE(ABORT, 'synthetic project deletion failure'); END`); err != nil {
			t.Fatal(err)
		}
		ids, err := f.s.DeleteProject(f.ctx, f.project.ID)
		if err == nil || ids != nil {
			t.Fatal("failed transaction returned cleanup IDs")
		}
		assertProjectAuthRetained(t, f)
		p, err := f.s.GetProject(f.ctx, f.project.ID)
		if err != nil || p.ManagerAgentID == nil || *p.ManagerAgentID != f.agents[0].ID {
			t.Fatal("manager/project update partially committed", err)
		}
	})
	t.Run("unfinished-task-refusal-preserves-authorization", func(t *testing.T) {
		f := seedProjectAuth(t)
		if _, err := f.s.Pool.Exec(f.ctx, `INSERT INTO task_records(id,project_id,status,document,version)VALUES($1,$2,'preparing','{"view":{"task":{"status":"preparing","version":1,"number":1}}}',1)`, uuid.New(), f.project.ID); err != nil {
			t.Fatal(err)
		}
		_, err := f.s.DeleteProject(f.ctx, f.project.ID)
		if !apperr.Is(err, apperr.CodeTaskNotIdle) {
			t.Fatal("unfinished task no longer protects project", err)
		}
		assertProjectAuthRetained(t, f)
	})
	t.Run("busy-agent-refusal-preserves-authorization", func(t *testing.T) {
		f := seedProjectAuth(t)
		if _, _, err := f.s.InsertMessageAndRun(f.ctx, store.NewRun{AgentID: f.agents[0].ID, RunID: uuid.New(), Text: "queued", Start: false, WhenBusy: "queue", InstanceID: uuid.New()}); err != nil {
			t.Fatal(err)
		}
		_, err := f.s.DeleteProject(f.ctx, f.project.ID)
		if !apperr.Is(err, apperr.CodeAgentNotIdle) {
			t.Fatal("busy Agent no longer protects project", err)
		}
		assertProjectAuthRetained(t, f)
	})
}

func projectVersionCount(t *testing.T, f projectAuthFixture, account uuid.UUID) int {
	t.Helper()
	var n int
	if err := f.s.Pool.QueryRow(f.ctx, `SELECT count(*) FROM project_cli_versions WHERE account_id=$1`, account).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}
