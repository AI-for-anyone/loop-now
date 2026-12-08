package commands

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"time"

	"loop-now/internal/loopctl/cli"
	"loop-now/internal/loopctl/conn"
	"loop-now/internal/loopctl/output"
)

var (
	projectArg     = cli.Arg{Name: "project", Description: "Project name or project ID, from project list"}
	projectNameArg = cli.Arg{Name: "name", Description: "Project name, 1 to 100 characters; cannot contain / or #, cannot start with @, and cannot be in UUID format"}
	scopeFlags     = []cli.Flag{
		{Name: "project", Type: cli.TypeString, Description: "Project name or project ID, from project list"},
		{Name: "platform", Type: cli.TypeBool, Description: "Agents held by the platform (belonging to no project; the address is the name)"},
	}
	// Listing and creating Agents requires a scope: an Agent's owner cannot be changed, so the default project is not
	// used as an implicit scope.
	scopeRequired = cli.Constraint{Kind: cli.ExactlyOne, Flags: []string{"project", "platform"}, Hint: "Run loopctl project list to see the projects."}
	// For usage and anomalies the scope is a filter; when neither is given, everything is included.
	scopeOptional = cli.Constraint{Kind: cli.AtMostOne, Flags: []string{"project", "platform"}}
)

func addProject(r *cli.Registry) {
	r.Add(&cli.Command{
		Path:       []string{"project", "list"},
		Summary:    "For platform Agents, discover projects and their current Manager; for external identities, the project list (default project first)",
		Identities: both,
		Network:    true,
		Retry:      true,
		Output:     "Agent: PlatformProjectDirectory; external: {projects: Project[]}",
		Run: func(ctx context.Context, inv *cli.Invocation) (any, error) {
			return get(ctx, inv, nil, "projects")
		},
	})
	r.Add(&cli.Command{
		Path:       []string{"project", "get"},
		Summary:    "Show a project: whether it is the default project, its Manager and its number of Agents; an Agent: a platform Agent any project, a project's Manager its own",
		Identities: both,
		Network:    true,
		Retry:      true,
		Args:       []cli.Arg{projectArg},
		Output:     "Project",
		Run: func(ctx context.Context, inv *cli.Invocation) (any, error) {
			id, err := projectID(ctx, inv, inv.Args[0])
			if err != nil {
				return nil, err
			}
			return get(ctx, inv, nil, "projects", id)
		},
	})
	r.Add(&cli.Command{
		Path:       []string{"project", "create"},
		Summary:    "Create a project in the default organization; the name is unique among undeleted projects, and a duplicate returns name_conflict. " + manageNote,
		Identities: both,
		Network:    true,
		Args:       []cli.Arg{projectNameArg},
		Flags: []cli.Flag{
			{Name: "folder", Type: cli.TypeString, Description: "A folder bound as the project's local directory, created when missing: an absolute path, or \"~/…\" (quoted) for the home folder of the person running Loop Now"},
		},
		Output: "Project",
		Run: func(ctx context.Context, inv *cli.Invocation) (any, error) {
			body := map[string]any{"name": inv.Args[0]}
			if inv.Has("folder") {
				body["folder"] = inv.String("folder")
			}
			return manageSend(ctx, inv, http.MethodPost, body, "projects")
		},
	})
	r.Add(&cli.Command{
		Path:       []string{"project", "rename"},
		Summary:    "Rename a project; the addresses of its Agents change with it, and it can be renamed even while Agents are busy. " + manageNote,
		Identities: both,
		Network:    true,
		Args:       []cli.Arg{projectArg, projectNameArg},
		Output:     "Project",
		Run: func(ctx context.Context, inv *cli.Invocation) (any, error) {
			id, err := projectID(ctx, inv, inv.Args[0])
			if err != nil {
				return nil, err
			}
			return manageSend(ctx, inv, http.MethodPatch, map[string]any{"name": inv.Args[1]}, "projects", id)
		},
	})
	r.Add(&cli.Command{
		Path:        []string{"project", "delete"},
		Summary:     "Soft-delete a project: all its Agents must be idle, otherwise agent_not_idle; the default project cannot be deleted. Its Agents are handled as deleted Agents, the Manager is removed, and the name can be reused. " + manageNote + " Deleting is always asked about",
		Identities:  both,
		Network:     true,
		Destructive: true,
		Args:        []cli.Arg{projectArg},
		Output:      "null",
		Run: func(ctx context.Context, inv *cli.Invocation) (any, error) {
			id, err := projectID(ctx, inv, inv.Args[0])
			if err != nil {
				return nil, err
			}
			return manageSend(ctx, inv, http.MethodDelete, nil, "projects", id)
		},
	})
	r.Add(&cli.Command{
		Path:       []string{"project", "manager", "set"},
		Summary:    "Assign or change the project Manager; it must be an undeleted Agent in this project. " + manageNote,
		Identities: both,
		Network:    true,
		Args:       []cli.Arg{projectArg, agentArg},
		Output:     "Project",
		Run: func(ctx context.Context, inv *cli.Invocation) (any, error) {
			id, err := projectID(ctx, inv, inv.Args[0])
			if err != nil {
				return nil, err
			}
			agent, err := agentID(ctx, inv, inv.Args[1])
			if err != nil {
				return nil, err
			}
			return manageSend(ctx, inv, http.MethodPut, map[string]any{"agentId": agent}, "projects", id, "manager")
		},
	})
	r.Add(&cli.Command{
		Path:       []string{"project", "manager", "clear"},
		Summary:    "Remove the project Manager; succeeds even when there was none. " + manageNote,
		Identities: both,
		Network:    true,
		Args:       []cli.Arg{projectArg},
		Output:     "Project",
		Run: func(ctx context.Context, inv *cli.Invocation) (any, error) {
			id, err := projectID(ctx, inv, inv.Args[0])
			if err != nil {
				return nil, err
			}
			return manageSend(ctx, inv, http.MethodDelete, nil, "projects", id, "manager")
		},
	})
}

// projectID resolves a project name or ID to a project ID: a UUID is used directly (project names cannot have UUID
// format), anything else is matched exactly by name among projects that are not deleted.
func projectID(ctx context.Context, inv *cli.Invocation, ref string) (string, error) {
	if IsUUID(ref) || inv.Identity == cli.IdentityAgent {
		// The Agent API takes a project's name in the path too.
		return ref, nil
	}
	resp, e := inv.Client.Do(ctx, conn.Request{Method: http.MethodGet, Path: []string{"projects"}, Retry: true})
	if e != nil {
		return "", e
	}
	var body struct {
		Projects []struct {
			ID   string `json:"id"`
			Name string `json:"name"`
		} `json:"projects"`
	}
	if err := json.Unmarshal(resp.Data, &body); err != nil {
		return "", output.Errorf(output.CodeUnexpectedResponse, "Could not parse the project list response.")
	}
	for _, p := range body.Projects {
		if p.Name == ref {
			return p.ID, nil
		}
	}
	return "", output.Errorf(output.CodeNotFound, "There is no project named %q. Run loopctl project list to see the projects.", ref)
}

// scopePath returns the path for listing and creating Agents: /projects/{projectId}/agents or /platform/agents.
func scopePath(ctx context.Context, inv *cli.Invocation) ([]string, error) {
	if inv.Bool("platform") {
		return []string{"platform", "agents"}, nil
	}
	id, err := projectID(ctx, inv, inv.String("project"))
	if err != nil {
		return nil, err
	}
	return []string{"projects", id, "agents"}, nil
}

// scopeQuery adds the optional scope to the query parameters for usage and anomalies.
func scopeQuery(ctx context.Context, inv *cli.Invocation, q url.Values) error {
	if inv.Bool("platform") {
		q.Set("platform", "true")
	}
	if inv.Has("project") {
		id, err := projectID(ctx, inv, inv.String("project"))
		if err != nil {
			return err
		}
		q.Set("projectId", id)
	}
	return nil
}

// manageNote is what an Agent's write to projects and Agents does, for the command summaries.
const manageNote = "An Agent (a platform Agent; a project's Manager for its own project's Agents) waits until the person approves it (a manage card), unless it runs in full mode: rejected is approval_denied (exit 6), no answer within 9 minutes approval_timeout (exit 8), and then nothing changes; run it with your shell's longest timeout"

// manageWait is how long an Agent's manage write may wait for the person: longer than the server waits (9 minutes).
const manageWait = 10 * time.Minute

// manageSend sends a write to projects or Agents; an Agent's waits for the person's answer.
func manageSend(ctx context.Context, inv *cli.Invocation, method string, body any, path ...string) (any, error) {
	r := conn.Request{Method: method, Path: path}
	if inv.Identity == cli.IdentityAgent {
		r.Wait = manageWait
	}
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return nil, output.Errorf(output.CodeInternalError, "Could not encode the request body: %v", err)
		}
		r.Body, r.ContentType = b, "application/json"
	}
	return call(ctx, inv, r)
}
