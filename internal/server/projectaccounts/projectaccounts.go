// Package projectaccounts owns a project's shared CLI accounts (gh, gcloud, lark-cli, database CLIs and the other
// template CLIs): creating, replacing, renaming and deleting them, each Agent's choice of account, and the safe views of
// them. The platform keeps no model accounts: every Agent runtime uses its own CLI's login.
package projectaccounts

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"

	"loop-now/internal/server/apperr"
	"loop-now/internal/server/clicredential"
	"loop-now/internal/server/clitemplate"
	cm "loop-now/internal/server/credentialmodel"
	"loop-now/internal/server/larkauth"
	"loop-now/internal/server/store"
)

// DefaultMaxCredential is the size limit of one credential when none is configured.
const DefaultMaxCredential = 64 << 10

// errUnavailable marks an account whose current credential cannot be used.
var errUnavailable = errors.New("the account's credential is unavailable")

// Metadata is the safe view of the credential an Agent uses for a CLI; it never contains secret material.
type Metadata struct {
	ProjectID  *uuid.UUID            `json:"projectId,omitempty"`
	AccountID  *uuid.UUID            `json:"accountId,omitempty"`
	Status     string                `json:"status"`
	UpdatedAt  string                `json:"updatedAt"`
	FieldNames []string              `json:"fieldNames"`
	EnvNames   []string              `json:"envNames"`
	FilePaths  []string              `json:"filePaths"`
	Warnings   []clitemplate.Warning `json:"warnings"`
	VersionID  *uuid.UUID            `json:"versionId,omitempty"`
}

// Service owns a project's CLI accounts.
type Service struct {
	Store         *store.Store
	Templates     *clitemplate.Catalog
	MaxCredential int64
	// CancelCLILogins cancels the CLI logins in progress for an account that is being deleted.
	CancelCLILogins func(context.Context, uuid.UUID, *uuid.UUID) error
	// Changed is told about each Agent whose credentials may have changed (so its runtime restarts with them).
	Changed func(uuid.UUID)
	Log     *slog.Logger
}

// New returns the service; max <= 0 means DefaultMaxCredential.
func New(st *store.Store, templates *clitemplate.Catalog, max int64, log *slog.Logger) *Service {
	if max <= 0 {
		max = DefaultMaxCredential
	}
	return &Service{Store: st, Templates: templates, MaxCredential: max, Log: log}
}
func validateAccountName(name string) error {
	if strings.TrimSpace(name) == "" || strings.TrimSpace(name) != name || !utf8.ValidString(name) || utf8.RuneCountInString(name) > 200 || strings.IndexFunc(name, unicode.IsControl) >= 0 {
		return apperr.Invalid("name", "Must be between 1 and 200 characters, with no leading or trailing whitespace and no control characters.")
	}
	return nil
}

// ValidateSlot checks that purpose and cli name an account slot: purpose cli and a CLI with a template.
func (p *Service) ValidateSlot(purpose string, cli *string) (string, error) {
	if purpose == store.PurposeCLI && cli != nil && *cli != "" {
		if _, ok := p.Templates.Get(*cli); !ok {
			return "", apperr.Invalid("cli", "There is no CLI template that accepts credentials for this CLI.")
		}
		return *cli, nil
	}
	return "", apperr.Invalid("purpose", "An account is for a CLI: purpose must be cli, with cli set (the platform keeps no model accounts).")
}
func (p *Service) prepare(ctx context.Context, slot string, input cm.CredentialInput) (store.ProjectCredentialWrite, func(), error) {
	var plain []byte
	w := store.ProjectCredentialWrite{}
	release := func() { clear(plain) }
	if input.Type != "cli" {
		return w, release, apperr.Invalid("credential.type", "A CLI account requires type cli with template fields.")
	}
	template, ok := p.Templates.Get(slot)
	if !ok {
		return w, release, apperr.Invalid("cli", "There is no template for this CLI.")
	}
	for key := range input.Fields {
		if !slices.ContainsFunc(template.Fields, func(f clitemplate.Field) bool { return f.Name == key }) {
			return w, release, apperr.Invalid("credential.fields", "Contains fields that the template does not declare.")
		}
	}
	payload, names, err := template.Render(input.Fields)
	if err != nil {
		return w, release, err
	}
	plain, err = json.Marshal(payload)
	if err != nil {
		return w, release, apperr.Invalid("credential.fields", "The template credential has an invalid format.")
	}
	w.Meta = store.CredentialMeta{TemplateVersion: template.CredentialFormat(), FieldNames: names, EnvNames: payload.EnvNames(), FilePaths: payload.FilePaths()}
	w.TemplateSource = "builtin"
	if slot == "gcloud" {
		w.AuthMethod = "service_account"
	}
	if int64(len(plain)) > p.MaxCredential {
		release()
		return w, func() {}, apperr.TooLarge("The credential exceeds the size limit.")
	}
	w.Secret = plain
	return w, release, nil
}
func (p *Service) accountView(ctx context.Context, r store.ProjectCredentialRecord) cm.Account {
	v := r.View
	if v.DeletedAt != nil {
		return v
	}
	var plain []byte
	var err error
	if r.CLI != nil {
		plain = r.CLI.Secret
		template, ok := p.Templates.Get(r.CLI.CLIName)
		if !ok || r.TemplateSource != "builtin" {
			err = errUnavailable
			if v.Template != nil {
				v.Template.Status = "template_removed"
			}
		} else {
			v.Template.Warnings = template.PlatformWarnings()
			if r.CLI.TemplateVersion != template.CredentialFormat() {
				err = errUnavailable
				v.Template.Status = "incompatible"
			}
		}
		if err == nil {
			if v.CLI != nil && *v.CLI == "gcloud" && v.AuthMethod != nil && *v.AuthMethod == "oauth" {
				c, e := clicredential.DecodeGoogle(plain)
				err = e
				if err == nil && (v.AccountLabel == nil || *v.AccountLabel != c.Account) {
					err = errUnavailable
				}
			} else if v.CLI != nil && *v.CLI == "lark-cli" && v.AuthMethod != nil && *v.AuthMethod == "oauth" {
				c, e := clicredential.DecodeLark(plain)
				err = e
				if err == nil && (v.LarkIdentity == nil || c.Identity.Brand != v.LarkIdentity.Brand || c.Identity.AppID != v.LarkIdentity.AppID || c.Identity.OpenID != v.LarkIdentity.OpenID) {
					err = errUnavailable
				}
			} else {
				var payload clitemplate.Payload
				if json.Unmarshal(plain, &payload) != nil {
					err = errUnavailable
				}
				if v.CLI != nil && *v.CLI == "gh" && v.AuthMethod != nil && *v.AuthMethod == "oauth" && payload.Env["GH_TOKEN"] == "" {
					err = errUnavailable
				}
				if v.CLI != nil && *v.CLI == "lark-cli" && err == nil {
					app, e := larkauth.DecodeApplication(plain)
					err = e
					if e == nil {
						v.LarkApplication = &cm.LarkApplication{Brand: app.Brand, AppID: app.AppID}
					}
				}
			}
		}
	} else {
		err = errUnavailable
	}
	if err != nil {
		v.Status = "unavailable"
	}
	return v
}
func (p *Service) viewCaptured(ctx context.Context, v cm.Account) cm.Account {
	// Load the captured version, not today's account pointer. This preserves the
	// configuration read baseline even when a replacement commits afterwards.
	if v.DeletedAt != nil || v.CurrentVersionID == nil {
		return v
	}
	r := store.ProjectCredentialRecord{View: v}
	row, source, e := p.Store.GetProjectCLIVersion(ctx, v.ID, *v.CurrentVersionID)
	if e != nil {
		v.Status = "unavailable"
		return v
	}
	r.CLI = &row
	r.TemplateSource = source
	return p.accountView(ctx, r)
}
func (p *Service) changed(ctx context.Context, project uuid.UUID) {
	if p.Changed == nil {
		return
	}
	agents, err := p.Store.ListAgents(ctx, store.ProjectScope(project))
	if err != nil {
		return
	}
	for _, a := range agents {
		p.Changed(a.ID)
	}
}
func (p *Service) List(ctx context.Context, project uuid.UUID, purpose, slot string) (cm.AccountList, error) {
	rows, rev, e := p.Store.ListProjectCredentials(ctx, project, purpose, slot)
	out := cm.AccountList{ProjectID: project, CredentialsRevision: rev, Accounts: []cm.Account{}}
	if e != nil {
		return out, e
	}
	for _, r := range rows {
		out.Accounts = append(out.Accounts, p.accountView(ctx, r))
	}
	return out, nil
}
func (p *Service) Get(ctx context.Context, project, id uuid.UUID) (cm.Account, error) {
	r, e := p.Store.GetProjectCredential(ctx, project, id)
	if e != nil {
		return cm.Account{}, e
	}
	return p.accountView(ctx, r), nil
}
func (p *Service) Create(ctx context.Context, project uuid.UUID, in cm.Create) (cm.Account, error) {
	if e := validateAccountName(in.Name); e != nil {
		return cm.Account{}, e
	}
	slot, e := p.ValidateSlot(in.Purpose, in.CLI)
	if e != nil {
		return cm.Account{}, e
	}
	w, release, e := p.prepare(ctx, slot, in.Credential)
	defer release()
	if e != nil {
		return cm.Account{}, e
	}
	r, e := p.Store.CreateProjectCredential(ctx, project, in.Purpose, slot, in.Name, w)
	if e != nil {
		return cm.Account{}, e
	}
	p.changed(ctx, project)
	return p.accountView(ctx, r), nil
}
func (p *Service) Rename(ctx context.Context, project, id uuid.UUID, in cm.Rename) (cm.Account, error) {
	if e := validateAccountName(in.Name); e != nil {
		return cm.Account{}, e
	}
	r, e := p.Store.MutateProjectCredential(ctx, project, id, in.ExpectedRevision, &in.Name, nil, false)
	if e != nil {
		return cm.Account{}, e
	}
	p.changed(ctx, project)
	return p.accountView(ctx, r), nil
}
func (p *Service) Replace(ctx context.Context, project, id uuid.UUID, in cm.Replace) (cm.Account, error) {
	r, e := p.Store.GetProjectCredential(ctx, project, id)
	if e != nil {
		return cm.Account{}, e
	}
	slot, e := p.ValidateSlot(r.View.Purpose, r.View.CLI)
	if e != nil {
		return cm.Account{}, e
	}
	w, release, e := p.prepare(ctx, slot, in.Credential)
	defer release()
	if e != nil {
		return cm.Account{}, e
	}
	r, e = p.Store.MutateProjectCredential(ctx, project, id, in.ExpectedRevision, nil, &w, false)
	if e != nil {
		return cm.Account{}, e
	}
	p.changed(ctx, project)
	return p.accountView(ctx, r), nil
}
func (p *Service) Delete(ctx context.Context, project, id uuid.UUID, expected int64) (cm.Account, error) {
	r, e := p.Store.MutateProjectCredential(ctx, project, id, expected, nil, nil, true)
	if e != nil {
		return cm.Account{}, e
	}
	if p.CancelCLILogins != nil {
		if e = p.CancelCLILogins(ctx, project, &id); e != nil && p.Log != nil {
			p.Log.Warn("CLI login resource cleanup timed out", "stage", "deleted_account_login_cleanup", "accountId", id.String())
		}
	}
	p.changed(ctx, project)
	return r.View, nil
}
func (p *Service) Selections(ctx context.Context, agent uuid.UUID) (cm.Selections, error) {
	out, e := p.Store.GetCredentialSelections(ctx, agent)
	if e != nil {
		return out, e
	}
	filtered := []cm.Selection{}
	for _, v := range out.Selections {
		if v.Purpose == store.PurposeCLI {
			if _, ok := p.Templates.Get(*v.CLI); !ok {
				continue
			}
		}
		for i := range v.Candidates {
			v.Candidates[i] = p.viewCaptured(ctx, v.Candidates[i])
			if v.ResolvedAccountID != nil && v.Candidates[i].ID == *v.ResolvedAccountID && (v.Candidates[i].Status == "unavailable" || v.Candidates[i].Status == "requires_login") {
				v.Status = v.Candidates[i].Status
			}
		}
		filtered = append(filtered, v)
	}
	out.Selections = filtered
	return out, nil
}
func (p *Service) Select(ctx context.Context, agent uuid.UUID, in cm.SelectionPut) (cm.Selections, error) {
	if _, e := p.ValidateSlot(in.Purpose, in.CLI); e != nil {
		return cm.Selections{}, e
	}
	out, e := p.Store.PutCredentialSelection(ctx, agent, in)
	if e != nil {
		return out, e
	}
	if p.Changed != nil {
		p.Changed(agent)
	}
	return p.Selections(ctx, agent)
}
func (p *Service) Impact(ctx context.Context, project uuid.UUID, purpose, slot string, account *uuid.UUID) (cm.Impact, error) {
	return p.Store.ProjectCredentialImpact(ctx, project, purpose, slot, account)
}

// CurrentCLIMetadata adapts the shared account into the old safe Agent read
// shape. Resolve once, then read that captured version, never a newer pointer.
func (p *Service) CurrentCLIMetadata(ctx context.Context, agent uuid.UUID, cli string) (*Metadata, error) {
	selections, err := p.Selections(ctx, agent)
	if err != nil {
		return nil, err
	}
	for _, choice := range selections.Selections {
		if choice.Purpose != store.PurposeCLI || choice.CLI == nil || *choice.CLI != cli || choice.ResolvedAccountID == nil || choice.ResolvedVersionID == nil {
			continue
		}
		row, source, err := p.Store.GetProjectCLIVersion(ctx, *choice.ResolvedAccountID, *choice.ResolvedVersionID)
		if err != nil {
			return nil, err
		}
		status := "set"
		warnings := []clitemplate.Warning{}
		template, ok := p.Templates.Get(cli)
		if !ok || source != "builtin" {
			status = "unavailable"
		} else {
			warnings = template.PlatformWarnings()
			if row.TemplateVersion != template.CredentialFormat() {
				status = "needs_reentry"
			}
		}
		return &Metadata{ProjectID: &selections.ProjectID, AccountID: choice.ResolvedAccountID, VersionID: choice.ResolvedVersionID, Status: status, UpdatedAt: row.UpdatedAt.UTC().Format("2006-01-02T15:04:05.000Z07:00"), FieldNames: nonNilMetadataStrings(row.FieldNames), EnvNames: nonNilMetadataStrings(row.EnvNames), FilePaths: nonNilMetadataStrings(row.FilePaths), Warnings: warnings}, nil
	}
	return nil, nil
}

func nonNilMetadataStrings(values []string) []string {
	if values == nil {
		return []string{}
	}
	return values
}
