package httpapi

import (
	"errors"
	"mime"
	"net/http"
	"strconv"
	"strings"
	"unicode"

	"github.com/google/uuid"

	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/apperr"
	"loop-now/internal/server/conversation"
	"loop-now/internal/server/modelcatalog"
)

func platformResult(command string) apitypes.ConsoleCommandResult {
	return apitypes.ConsoleCommandResult{Handled: true, Source: "platform", Command: command}
}

// platformConsoleCommand claims only the platform's built-in commands; other slash commands go on to plugins or the
// regular message chain.
func (s *Server) platformConsoleCommand(r *http.Request, agentID uuid.UUID, text string) (apitypes.ConsoleCommandResult, bool, error) {
	trimmed := strings.TrimSpace(text)
	if !strings.HasPrefix(trimmed, "/") {
		return apitypes.ConsoleCommandResult{}, false, nil
	}
	body := strings.TrimPrefix(trimmed, "/")
	name, args := body, ""
	if i := strings.IndexFunc(body, unicode.IsSpace); i >= 0 {
		name, args = body[:i], strings.TrimSpace(body[i:])
	}
	if !conversation.IsPlatformCommand(name) {
		return apitypes.ConsoleCommandResult{}, false, nil
	}
	out := platformResult(name)
	if name != "compact" && name != "export" && name != "resume" && args != "" {
		return out, true, apperr.Invalid("text", "/"+name+" takes no arguments.")
	}
	switch name {
	case "session":
		status, err := s.Conv.Status(r.Context(), agentID)
		if err != nil {
			return out, true, err
		}
		agent, err := s.Store.GetAgent(r.Context(), agentID)
		if err != nil {
			return out, true, err
		}
		if s.Models.AwaitModel(r.Context(), agent.ModelProvider, agent.ModelID) {
			if agent, err = s.Store.GetAgent(r.Context(), agentID); err != nil {
				return out, true, err
			}
		}
		thinking, err := s.Models.Snapshot().RunThinking(agent.ModelProvider, agent.ModelID, agent.ThinkingLevel)
		if notListed := (*modelcatalog.NotListedError)(nil); errors.As(err, &notListed) {
			return out, true, apperr.Conflict(apperr.CodeConsoleCommandFailed, notListed.Error())
		}
		if err != nil {
			return out, true, err
		}
		out.Session = &apitypes.ConsoleSessionStatus{Status: status, Model: apitypes.ModelRef{Provider: agent.ModelProvider, ModelID: agent.ModelID}, ThinkingLevel: thinking}
		last, err := s.Conv.LastCompaction(r.Context(), agentID)
		if err != nil {
			return out, true, err
		}
		if last != nil {
			run := apitypes.FromRun(*last)
			out.Session.LastCompaction = &run
		}
	case "new":
		sess, err := s.Conv.NewSession(r.Context(), agentID)
		if err != nil {
			return out, true, err
		}
		out.ResetSession = &sess
	case "reload":
		stopped, err := s.Conv.Reload(r.Context(), agentID)
		if err != nil {
			return out, true, err
		}
		out.ProcessStopped = &stopped
	case "compact":
		ended, err := s.Conv.Compact(r.Context(), agentID, args)
		if err != nil {
			return out, true, err
		}
		run := apitypes.FromRun(ended)
		out.CompactRun = &run
		if c := run.Compaction; c != nil {
			out.TokensBefore, out.EstimatedTokensAfter = c.TokensBefore, c.EstimatedTokensAfter
		}
	case "copy":
		message, err := s.Conv.LatestReply(r.Context(), agentID)
		if err != nil {
			return out, true, err
		}
		if message != nil {
			out.CopyText = &message.Text
		}
	case "export":
		if err := s.Conv.RequireCommand(r.Context(), agentID, "export"); err != nil {
			return out, true, err
		}
		format := args
		if format == "" {
			format = "html"
		}
		if format != "html" && format != "jsonl" {
			return out, true, apperr.Invalid("text", "/export accepts only html or jsonl.")
		}
		out.ExportFormat = &format
	case "resume":
		if args == "" {
			sessions, err := s.Conv.ListResumeSessions(r.Context(), agentID)
			if err != nil {
				return out, true, err
			}
			out.ResumeSessions = make([]apitypes.ConsoleResumeSession, 0, len(sessions))
			for _, sess := range sessions {
				out.ResumeSessions = append(out.ResumeSessions, apitypes.ConsoleResumeSession{ID: sess.ID, Title: sess.Title, Preview: sess.Preview, UpdatedAt: sess.UpdatedAt, Current: sess.Current})
			}
		} else {
			sess, err := s.Conv.ResumeSession(r.Context(), agentID, args)
			if err != nil {
				return out, true, err
			}
			out.ResumedSession = &sess
		}
	}
	return out, true, nil
}

func (s *Server) exportSession(w http.ResponseWriter, r *http.Request) {
	agentID, err := pathUUID(r, "agentId")
	if err != nil {
		s.fail(w, r, err)
		return
	}
	out, err := s.Conv.Export(r.Context(), agentID, r.URL.Query().Get("format"))
	if err != nil {
		s.fail(w, r, err)
		return
	}
	w.Header().Set("Content-Type", out.ContentType)
	w.Header().Set("Content-Length", strconv.Itoa(len(out.Data)))
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": out.Filename}))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(out.Data)
}
