package store

import (
	"context"
	"regexp"
	"strconv"
	"strings"

	"github.com/google/uuid"

	"loop-now/internal/server/taskmodel"
)

// taskNumberSearch is a search that may name a task number: 12 or #12.
var taskNumberSearch = regexp.MustCompile(`^#?([0-9]{1,18})$`)

// likeEscaper escapes the LIKE wildcards (and the escape character) of a search, so it matches literally.
var likeEscaper = strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)

// ListTaskPage returns one numbered page of the tasks of the organization's projects that are not deleted (listTasks,
// GET /tasks): the tasks that match every filter of q in its order, their total, and their counts by status over every
// filter but the statuses. The counts and the page are read in one read transaction, so they agree. A project in q
// that does not exist or is deleted is 404; a page past the end has no tasks.
func (s *Store) ListTaskPage(ctx context.Context, org uuid.UUID, q taskmodel.ListQuery) (taskmodel.ListPage, error) {
	out := taskmodel.ListPage{Tasks: []taskmodel.Summary{}, Page: q.Page, PageSize: q.PageSize}
	if q.ProjectID != nil {
		if _, err := s.GetProject(ctx, *q.ProjectID); err != nil {
			return out, err
		}
	}
	args := []any{org}
	arg := func(v any) string {
		args = append(args, v)
		return "$" + strconv.Itoa(len(args))
	}
	where := []string{"p.organization_id=$1", "p.deleted_at IS NULL"}
	if q.ProjectID != nil {
		where = append(where, "t.project_id="+arg(*q.ProjectID))
	}
	if q.AgentID != nil {
		// The Agent of a current node; a document stored before forks names its one current node's Agent only.
		agent := arg(*q.AgentID)
		where = append(where, `(t.document->>'$.view.task.currentAgentId'=`+agent+
			` OR EXISTS(SELECT 1 FROM json_each(t.document,'$.view.task.currentNodes') cn WHERE cn.value->>'agentId'=`+agent+`))`)
	}
	if search := strings.TrimSpace(q.Search); search != "" {
		like := arg("%" + likeEscaper.Replace(search) + "%")
		match := `t.document->>'$.view.task.title' LIKE ` + like + ` ESCAPE '\' OR t.document->>'$.view.task.branch' LIKE ` + like + ` ESCAPE '\'`
		if m := taskNumberSearch.FindStringSubmatch(search); m != nil {
			n, _ := strconv.ParseInt(m[1], 10, 64)
			match += " OR t.number=" + arg(n)
		}
		where = append(where, "("+match+")")
	}
	from := ` FROM task_records t JOIN projects p ON p.id=t.project_id WHERE ` + strings.Join(where, " AND ")

	tx, err := s.Pool.BeginRead(ctx)
	if err != nil {
		return out, err
	}
	defer tx.Rollback(ctx)
	rows, err := tx.Query(ctx, `SELECT t.status,count(*)`+from+` GROUP BY t.status`, args...)
	if err != nil {
		return out, err
	}
	for rows.Next() {
		var status string
		var n int64
		if err = rows.Scan(&status, &n); err != nil {
			rows.Close()
			return out, err
		}
		c := &out.Counts
		switch status {
		case "preparing":
			c.Preparing = n
		case "running":
			c.Running = n
		case "waiting":
			c.Waiting = n
		case "blocked":
			c.Blocked = n
		case "completed":
			c.Completed = n
		case "cancelled":
			c.Cancelled = n
		}
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return out, err
	}
	if len(q.Statuses) == 0 {
		out.Total = out.Counts.Preparing + out.Counts.Running + out.Counts.Waiting + out.Counts.Blocked + out.Counts.Completed + out.Counts.Cancelled
	} else {
		seen := map[string]bool{}
		for _, status := range q.Statuses {
			if !seen[status] {
				seen[status] = true
				out.Total += out.Counts.Of(status)
			}
		}
		from += ` AND t.status IN (SELECT value FROM json_each(` + arg(q.Statuses) + `))`
	}
	if out.Total == 0 || int64(q.Page-1)*int64(q.PageSize) >= out.Total {
		return out, tx.Commit(ctx)
	}

	dir := " DESC"
	if q.Ascending {
		dir = " ASC"
	}
	var order string
	switch q.Sort {
	case taskmodel.SortCreated:
		order = "t.created_at" + dir + ",t.id" + dir
	case taskmodel.SortNumber:
		// Tasks of different projects numbered before numbers became instance-wide may share one: equal numbers
		// follow by creation time.
		order = "t.number" + dir + ",t.created_at" + dir + ",t.id" + dir
	default:
		order = "t.updated_at" + dir + ",t.id" + dir
	}
	rows, err = tx.Query(ctx, `SELECT t.document,p.name`+from+` ORDER BY `+order+` LIMIT `+arg(q.PageSize)+` OFFSET `+arg((q.Page-1)*q.PageSize), args...)
	if err != nil {
		return out, err
	}
	defer rows.Close()
	for rows.Next() {
		var raw []byte
		var name string
		if err = rows.Scan(&raw, &name); err != nil {
			return out, err
		}
		var r taskmodel.Record
		if err = decodeTaskJSON(raw, &r); err != nil {
			return out, err
		}
		r.View.Task.Link = taskLink(name, r.View.Task.ID)
		out.Tasks = append(out.Tasks, r.View.Task)
	}
	if err = rows.Err(); err != nil {
		return out, err
	}
	return out, tx.Commit(ctx)
}
