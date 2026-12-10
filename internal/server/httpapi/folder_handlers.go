package httpapi

import (
	"mime"
	"net/http"
	"path"
	"path/filepath"
	"strconv"

	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/apperr"
	"loop-now/internal/server/folders"
	"loop-now/internal/server/taskmodel"
)

// folderOf resolves the folder a request operates on (an Agent folder, a task instance's folder or workspace, or the
// project or global context folder).
type folderOf func(r *http.Request) (folders.Folder, error)

func (s *Server) agentFolder(r *http.Request) (folders.Folder, error) {
	id, err := pathUUID(r, "agentId")
	if err != nil {
		return folders.Folder{}, err
	}
	return s.Folders.AgentFolder(r.Context(), id)
}

// agentWorkingFolder is the working folder the person picked for the Agent (Agent.workingDirectory), where its CLI
// works in its regular conversation. It is only read, never created; 404 for an Agent without one.
func (s *Server) agentWorkingFolder(r *http.Request) (folders.Folder, error) {
	id, err := pathUUID(r, "agentId")
	if err != nil {
		return folders.Folder{}, err
	}
	a, err := s.Store.GetAgent(r.Context(), id)
	if err != nil {
		return folders.Folder{}, err
	}
	if a.WorkingDirectory == nil || *a.WorkingDirectory == "" {
		return folders.Folder{}, apperr.NotFound("Working folder")
	}
	return folders.Folder{Dir: *a.WorkingDirectory, Existing: true}, nil
}

// taskNodeFolder is the folder of the task instance that runs the node in the path.
func (s *Server) taskNodeFolder(r *http.Request) (folders.Folder, error) {
	n, err := s.findTaskNode(r)
	if err != nil {
		return folders.Folder{}, err
	}
	return s.Folders.TaskInstanceFolder(n.RuntimeID), nil
}

// taskNodeWorkspace is the task workspace the node's step works in: its parallel branch's worktree or copy until
// that is removed, else the task's worktree or copy. It is only read, never created; 404 for a task without one.
func (s *Server) taskNodeWorkspace(r *http.Request) (folders.Folder, error) {
	d, n, err := s.findTaskDetailNode(r)
	if err != nil {
		return folders.Folder{}, err
	}
	w := d.Workspace
	if w == nil || w.Path == "" {
		return folders.Folder{}, apperr.NotFound("Task workspace")
	}
	dir := w.Path
	if n.Branch != nil {
		if b := w.Branch(*n.Branch); b != nil && b.Path != "" && b.State != taskmodel.WorkspaceStateRemoved {
			dir = b.Path
		}
	}
	return folders.Folder{Dir: dir, Existing: true}, nil
}

// readOnly is the folder of of, only read: a missing folder is 404 and is never created.
func readOnly(of folderOf) folderOf {
	return func(r *http.Request) (folders.Folder, error) {
		f, err := of(r)
		f.Existing = true
		return f, err
	}
}

// folderLocation answers where the folder is on this computer.
func (s *Server) folderLocation(of folderOf) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		f, err := of(r)
		if err != nil {
			s.fail(w, r, err)
			return
		}
		real, err := filepath.EvalSymlinks(f.Dir)
		if err != nil {
			real = f.Dir
		}
		writeJSON(w, http.StatusOK, apitypes.FolderLocation{Path: f.Dir, RealPath: real})
	}
}

func (s *Server) projectContextFolder(r *http.Request) (folders.Folder, error) {
	id, err := pathUUID(r, "projectId")
	if err != nil {
		return folders.Folder{}, err
	}
	return s.Folders.ProjectContextFolder(r.Context(), id)
}

func (s *Server) globalContextFolder(*http.Request) (folders.Folder, error) {
	return s.Folders.GlobalContextFolder(), nil
}

func (s *Server) listFolder(of folderOf) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		f, err := of(r)
		if err != nil {
			s.fail(w, r, err)
			return
		}
		q := r.URL.Query()
		limit := 0
		if v := q.Get("limit"); v != "" {
			if limit, err = strconv.Atoi(v); err != nil || limit < 1 || limit > folders.MaxPageSize {
				s.fail(w, r, apperr.Invalid("limit", "Must be an integer between 1 and 2000."))
				return
			}
		}
		page, err := f.List(q.Get("path"), q.Get("cursor"), limit)
		if err != nil {
			s.fail(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, apitypes.FromFolderPage(page))
	}
}

func (s *Server) downloadFolderFile(of folderOf) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		f, err := of(r)
		if err != nil {
			s.fail(w, r, err)
			return
		}
		file, info, err := f.Open(r.URL.Query().Get("path"))
		if err != nil {
			s.fail(w, r, err)
			return
		}
		defer file.Close()
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": path.Base(r.URL.Query().Get("path"))}))
		http.ServeContent(w, r, "", info.ModTime(), file)
	}
}

func (s *Server) putFolderFile(of folderOf) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		f, err := of(r)
		if err != nil {
			s.fail(w, r, err)
			return
		}
		create := false
		if v := r.URL.Query().Get("create"); v != "" {
			if create, err = strconv.ParseBool(v); err != nil {
				s.fail(w, r, apperr.Invalid("create", "Must be true or false."))
				return
			}
		}
		if r.ContentLength > s.O.Limits.MaxFolderUpload {
			s.fail(w, r, apperr.TooLarge("The file exceeds the upload size limit."))
			return
		}
		e, err := f.Write(r.URL.Query().Get("path"), r.Body, s.O.Limits.MaxFolderUpload, create)
		if err != nil {
			s.fail(w, r, err)
			return
		}
		s.folderChanged(r, r.URL.Query().Get("path"))
		writeJSON(w, http.StatusOK, apitypes.FromFolderEntry(e))
	}
}

func (s *Server) mkdirFolder(of folderOf) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		f, err := of(r)
		if err != nil {
			s.fail(w, r, err)
			return
		}
		var in apitypes.FolderPathInput
		if err := readJSON(w, r, jsonLimit, &in); err != nil {
			s.fail(w, r, err)
			return
		}
		e, err := f.Mkdir(in.Path)
		if err != nil {
			s.fail(w, r, err)
			return
		}
		s.folderChanged(r, in.Path)
		writeJSON(w, http.StatusCreated, apitypes.FromFolderEntry(e))
	}
}

func (s *Server) moveFolderEntry(of folderOf) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		f, err := of(r)
		if err != nil {
			s.fail(w, r, err)
			return
		}
		var in apitypes.FolderMoveInput
		if err := readJSON(w, r, jsonLimit, &in); err != nil {
			s.fail(w, r, err)
			return
		}
		e, err := f.Move(in.From, in.To)
		if err != nil {
			s.fail(w, r, err)
			return
		}
		s.folderChanged(r, in.To)
		writeJSON(w, http.StatusOK, apitypes.FromFolderEntry(e))
	}
}

func (s *Server) deleteFolderEntry(of folderOf) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		f, err := of(r)
		if err == nil {
			err = f.Delete(r.URL.Query().Get("path"))
		}
		if err != nil {
			s.fail(w, r, err)
			return
		}
		s.folderChanged(r, r.URL.Query().Get("path"))
		w.WriteHeader(http.StatusNoContent)
	}
}

func (s *Server) startGitPull(w http.ResponseWriter, r *http.Request) {
	id, err := pathUUID(r, "agentId")
	if err != nil {
		s.fail(w, r, err)
		return
	}
	var in apitypes.FolderGitPullInput
	if err := readJSON(w, r, jsonLimit, &in); err != nil {
		s.fail(w, r, err)
		return
	}
	p, err := s.Folders.StartGitPull(r.Context(), id, folders.GitPullInput{ActionID: in.ActionID, URL: in.URL, Branch: in.Branch, Path: in.Path})
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusAccepted, apitypes.FromFolderGitPull(p))
}

func (s *Server) getGitPull(w http.ResponseWriter, r *http.Request) {
	id, err := pathUUID(r, "agentId")
	if err != nil {
		s.fail(w, r, err)
		return
	}
	op, err := pathUUID(r, "operationId")
	if err != nil {
		s.fail(w, r, err)
		return
	}
	p, err := s.Folders.GitPull(r.Context(), id, op)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, apitypes.FromFolderGitPull(p))
}

func (s *Server) listGitPulls(w http.ResponseWriter, r *http.Request) {
	id, err := pathUUID(r, "agentId")
	if err != nil {
		s.fail(w, r, err)
		return
	}
	limit := 20
	if v := r.URL.Query().Get("limit"); v != "" {
		if limit, err = strconv.Atoi(v); err != nil || limit < 1 || limit > 100 {
			s.fail(w, r, apperr.Invalid("limit", "Must be an integer between 1 and 100."))
			return
		}
	}
	pulls, err := s.Folders.GitPulls(r.Context(), id, limit)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	out := apitypes.FolderGitPullList{Pulls: make([]apitypes.FolderGitPull, 0, len(pulls))}
	for _, p := range pulls {
		out.Pulls = append(out.Pulls, apitypes.FromFolderGitPull(p))
	}
	writeJSON(w, http.StatusOK, out)
}
