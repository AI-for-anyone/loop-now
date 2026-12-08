package httpapi

import "net/http"

// getAgentCallStats gives the model call figures of the Agent's current conversation.
func (s *Server) getAgentCallStats(w http.ResponseWriter, r *http.Request) {
	agentID, err := pathUUID(r, "agentId")
	if err != nil {
		s.fail(w, r, err)
		return
	}
	out, err := s.Records.CallStats(r.Context(), agentID)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

// getTaskNodeCallStats gives the model call figures of a task node's conversation.
func (s *Server) getTaskNodeCallStats(w http.ResponseWriter, r *http.Request) {
	if !s.taskReady(w, r) {
		return
	}
	task, err := pathUUID(r, "taskId")
	if err != nil {
		s.fail(w, r, err)
		return
	}
	node, err := pathUUID(r, "nodeRunId")
	if err != nil {
		s.fail(w, r, err)
		return
	}
	out, err := s.Tasks.NodeCallStats(r.Context(), principal(r), task, node)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}
