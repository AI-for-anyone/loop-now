// Package credentialmodel contains safe project credential views and strict
// input DTOs. Secrets have no implicit JSON encoding or printable representation.
package credentialmodel

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/google/uuid"
	"io"
	"loop-now/internal/server/clitemplate"
	"time"
)

type Template struct {
	Source           string                `json:"source"`
	CredentialFormat string                `json:"credentialFormat"`
	FieldNames       []string              `json:"fieldNames"`
	Warnings         []clitemplate.Warning `json:"warnings"`
	Status           string                `json:"status"`
}
type Account struct {
	ID               uuid.UUID        `json:"id"`
	ProjectID        uuid.UUID        `json:"projectId"`
	Purpose          string           `json:"purpose"`
	CLI              *string          `json:"cli"`
	Name             string           `json:"name"`
	AccountLabel     *string          `json:"accountLabel"`
	GitHubIdentity   *GitHubIdentity  `json:"githubIdentity"`
	LarkIdentity     *LarkIdentity    `json:"larkIdentity"`
	LarkApplication  *LarkApplication `json:"larkApplication"`
	Revision         int64            `json:"revision"`
	CurrentVersionID *uuid.UUID       `json:"currentVersionId"`
	AuthMethod       *string          `json:"authMethod"`
	Status           string           `json:"status"`
	Template         *Template        `json:"template"`
	CreatedAt        time.Time        `json:"createdAt"`
	UpdatedAt        time.Time        `json:"updatedAt"`
	DeletedAt        *time.Time       `json:"deletedAt"`
}
type AccountList struct {
	ProjectID           uuid.UUID `json:"projectId"`
	CredentialsRevision int64     `json:"credentialsRevision"`
	Accounts            []Account `json:"accounts"`
}
type Selection struct {
	Purpose           string     `json:"purpose"`
	CLI               *string    `json:"cli"`
	Mode              string     `json:"mode"`
	SelectedAccountID *uuid.UUID `json:"selectedAccountId"`
	ResolvedAccountID *uuid.UUID `json:"resolvedAccountId"`
	ResolvedVersionID *uuid.UUID `json:"resolvedVersionId"`
	Status            string     `json:"status"`
	Candidates        []Account  `json:"candidates"`
}
type Selections struct {
	AgentID             uuid.UUID   `json:"agentId"`
	ProjectID           uuid.UUID   `json:"projectId"`
	ConfigVersion       int64       `json:"configVersion"`
	CredentialsRevision int64       `json:"credentialsRevision"`
	Selections          []Selection `json:"selections"`
}
type ImpactAgent struct {
	AgentID           uuid.UUID  `json:"agentId"`
	Name              string     `json:"name"`
	Mode              string     `json:"mode"`
	SelectedAccountID *uuid.UUID `json:"selectedAccountId"`
	ResolvedAccountID *uuid.UUID `json:"resolvedAccountId"`
	Status            string     `json:"status"`
}
type Impact struct {
	ProjectID           uuid.UUID     `json:"projectId"`
	CredentialsRevision int64         `json:"credentialsRevision"`
	AccountID           *uuid.UUID    `json:"accountId"`
	Agents              []ImpactAgent `json:"agents"`
}
type CredentialInput struct {
	Type   string
	Fields map[string]string
}

func (CredentialInput) String() string   { return "[credential input]" }
func (CredentialInput) GoString() string { return "[credential input]" }
func (CredentialInput) MarshalJSON() ([]byte, error) {
	return nil, errors.New("secrets can only be encoded through the explicit credential channel")
}
func strict(data []byte, v any) error {
	d := json.NewDecoder(bytes.NewReader(data))
	d.DisallowUnknownFields()
	if d.Decode(v) != nil || d.Decode(new(any)) != io.EOF {
		return errors.New("invalid request fields or format")
	}
	return nil
}
func (c *CredentialInput) UnmarshalJSON(data []byte) error {
	var kind struct {
		Type string `json:"type"`
	}
	if json.Unmarshal(data, &kind) != nil {
		return errors.New("invalid credential format")
	}
	switch kind.Type {
	case "cli":
		var v struct {
			Type   string             `json:"type"`
			Fields map[string]*string `json:"fields"`
		}
		if strict(data, &v) != nil || len(v.Fields) == 0 {
			return errors.New("invalid credential CLI fields")
		}
		f := map[string]string{}
		for k, v := range v.Fields {
			if v == nil {
				return errors.New("invalid credential CLI fields")
			}
			f[k] = *v
		}
		*c = CredentialInput{Type: v.Type, Fields: f}
	default:
		return errors.New("invalid credential type")
	}
	return nil
}

type Create struct {
	Purpose    string          `json:"purpose"`
	CLI        *string         `json:"cli,omitempty"`
	Name       string          `json:"name"`
	Credential CredentialInput `json:"credential"`
}
type Rename struct {
	Name             string `json:"name"`
	ExpectedRevision int64  `json:"expectedRevision"`
}
type Replace struct {
	Credential       CredentialInput `json:"credential"`
	ExpectedRevision int64           `json:"expectedRevision"`
}
type SelectionPut struct {
	Purpose               string     `json:"purpose"`
	CLI                   *string    `json:"cli,omitempty"`
	AccountID             *uuid.UUID `json:"accountId"`
	ExpectedConfigVersion int64      `json:"expectedConfigVersion"`
}

func (s *SelectionPut) UnmarshalJSON(data []byte) error {
	type plain SelectionPut
	var v plain
	if strict(data, &v) != nil {
		return errors.New("invalid account selection fields")
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal(data, &fields) != nil {
		return errors.New("invalid account selection fields")
	}
	if _, ok := fields["accountId"]; !ok {
		return errors.New("accountId must be given explicitly")
	}
	for _, key := range []string{"purpose", "cli", "expectedConfigVersion"} {
		if raw, ok := fields[key]; ok && bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
			return fmt.Errorf("%s must not be null", key)
		}
	}
	if v.AccountID != nil && *v.AccountID == uuid.Nil {
		return errors.New("invalid accountId")
	}
	*s = SelectionPut(v)
	return nil
}

type PreconditionDetails struct {
	ResourceKind    string    `json:"resourceKind"`
	ResourceID      uuid.UUID `json:"resourceId"`
	ExpectedVersion int64     `json:"expectedVersion"`
	CurrentVersion  int64     `json:"currentVersion"`
}
type ResolutionDetails struct {
	AgentID             uuid.UUID   `json:"agentId"`
	ProjectID           uuid.UUID   `json:"projectId"`
	Purpose             string      `json:"purpose"`
	CLI                 *string     `json:"cli"`
	AccountID           *uuid.UUID  `json:"accountId"`
	CandidateAccountIDs []uuid.UUID `json:"candidateAccountIds"`
}

func (c *Create) UnmarshalJSON(data []byte) error {
	type plain Create
	var v plain
	if strict(data, &v) != nil {
		return errors.New("invalid account request fields or format")
	}
	*c = Create(v)
	return nil
}
