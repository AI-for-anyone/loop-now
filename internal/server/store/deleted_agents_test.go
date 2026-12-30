package store_test

import (
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/store"
)

func TestDeleteAgentData(t *testing.T) {
	for _, mode := range []string{"agent", "project", "upgrade"} {
		t.Run(mode, func(t *testing.T) {
			ctx := t.Context()
			s, project, manager, agent, _, _ := taskFixture(t)
			id := agent.ID
			e := recEnv{t: t, s: s, ctx: ctx, agent: id}
			run := e.turn("private message", "completed", "private reply")
			e.tool(run.ID, "call", "read", "succeeded")
			e.bgTask(run.ID, "job", time.Now())
			mustExec(t, s, `INSERT INTO permission_requests(id,agent_id,run_id,runtime,kind,title) VALUES($1,$2,$3,'example','tool','read')`, uuid.New(), id, run.ID)
			mustExec(t, s, `INSERT INTO model_calls(id,agent_id,run_id,seq) VALUES($1,$2,$3,1)`, uuid.New(), id, run.ID)
			other := recEnv{t: t, s: s, ctx: ctx, agent: manager.ID}
			other.turn("another chat", "completed", "another reply")

			seed := statsSeed{t: t, s: s, base: time.Now().UTC().Truncate(time.Hour)}
			seed.usage(id, 0, "assistant", &run.ID, nil, nil, 100, 37, 45, 6)
			runtime, task, _ := (projectMigrationEnv{s: s, project: project.ID}).oldTask(t, id, 3, true, true)
			turn := seed.turn(task, runtime, "task_node", "completed", 0, time.Second, nil, nil)
			seed.usage(id, 0, "assistant", nil, &task, &turn, 12, 20, 0, 0)
			if err := s.SaveTaskArchive(ctx, store.TaskArchive{RuntimeID: runtime, State: "active", Session: sampleSession(2)}); err != nil {
				t.Fatal(err)
			}
			message := seed.message(id, &manager.ID, 0, "keep this")
			seed.message(manager.ID, &id, 0, "keep this too")
			mustExec(t, s, `UPDATE inbox_messages SET reminder_run_id=$1 WHERE to_agent_id=$2`, run.ID, id)
			mustExec(t, s, `INSERT INTO ev.lifecycle_events(id,agent_id,type,task_id,inbox_message_id) VALUES ($1,$2,'task.started',$3,NULL),($4,$2,'inbox.sent',NULL,$5)`, uuid.New(), id, task, uuid.New(), message)

			blob := func(data string) string {
				t.Helper()
				sha, err := s.PutBlob(ctx, []byte(data))
				if err != nil {
					t.Fatal(err)
				}
				return sha
			}
			chat, tool, folder, skill, shared := blob("chat"), blob("tool"), blob("folder"), blob("skill"), blob("shared")
			mustExec(t, s, `INSERT INTO message_images(id,agent_id,blob_sha,mime_type,size,width,height,conversation_message_id)
				VALUES ($1,$2,$3,'image/png',4,1,1,$4),($5,$2,$6,'image/png',6,1,1,NULL)`, uuid.New(), id, chat, run.UserMessageID, uuid.New(), shared)
			mustExec(t, s, `INSERT INTO tool_images(id,run_id,tool_call_id,blob_sha256,mime_type) VALUES ($1,$2,'call',$3,'image/png')`, uuid.New(), run.ID, tool)
			source, copyID := uuid.New(), uuid.New()
			mustExec(t, s, `INSERT INTO agent_folder_sources(id,agent_id,path,kind) VALUES ($1,$2,'docs','files')`, source, id)
			mustExec(t, s, `INSERT INTO agent_folder_files(source_id,path,blob_sha256,size) VALUES ($1,'file',$2,6)`, source, folder)
			mustExec(t, s, `INSERT INTO agent_folder_legacy_applied(source_id,agent_id,files_written,files_deleted) VALUES ($1,$2,1,0)`, source, id)
			mustExec(t, s, `INSERT INTO agent_folder_git_pulls(id,agent_id,action_id,url,branch,path,status,finished_at) VALUES ($1,$2,$3,'example','main','code','succeeded',now())`, uuid.New(), id, uuid.New())
			mustExec(t, s, `INSERT INTO agent_skills(id,agent_id,name,description) VALUES ($1,$2,'notes','Take notes')`, copyID, id)
			mustExec(t, s, `INSERT INTO agent_skill_files(agent_skill_id,path,blob_sha256,size) VALUES ($1,'SKILL.md',$2,5)`, copyID, skill)

			// A chat upload can have the same bytes as files in other parts of the app.
			mustExec(t, s, `INSERT INTO inbox_attachments(id,message_id,ordinal,name,mime_type,size,sha256) VALUES ($1,$2,0,'file.png','image/png',6,$3)`, uuid.New(), message, shared)
			node := uuid.New()
			mustExec(t, s, `INSERT INTO task_artifacts(id,task_id,node_run_id,name,content_type,blob_sha256,size) VALUES ($1,$2,$3,'file.png','image/png',$4,6)`, uuid.New(), task, node, shared)
			mustExec(t, s, `INSERT INTO message_images(id,agent_id,task_id,node_run_id,runtime_id,blob_sha,mime_type,size,width,height,inbox_message_id)
				VALUES ($1,$2,$3,$4,$5,$6,'image/png',6,1,1,$7),($8,$2,$3,$4,$5,$6,'image/png',6,1,1,NULL)`, uuid.New(), id, task, node, runtime, shared, message, uuid.New())
			mustExec(t, s, `INSERT INTO tool_images(id,task_turn_id,tool_call_id,blob_sha256,mime_type) VALUES ($1,$2,'call',$3,'image/png')`, uuid.New(), turn, shared)
			mustExec(t, s, `INSERT INTO model_calls(id,agent_id,task_turn_id,seq) VALUES($1,$2,$3,1)`, uuid.New(), id, turn)

			switch mode {
			case "agent":
				if err := s.SoftDeleteAgent(ctx, id); err != nil {
					t.Fatal(err)
				}
			case "upgrade":
				mustExec(t, s, `UPDATE agents SET deleted_at=now() WHERE id=$1`, id)
				for _, want := range []int{1, 0} {
					if n, err := s.PurgeDeletedAgentsData(ctx, time.Millisecond); err != nil || n != want {
						t.Fatalf("purged %d Agents, want %d: %v", n, want, err)
					}
				}
			case "project":
				if _, err := s.DeleteProject(ctx, project.ID); err != nil {
					t.Fatal(err)
				}
			}

			count := func(want int, from string, args ...any) {
				t.Helper()
				var got int
				if err := s.Pool.QueryRow(ctx, "SELECT count(*) FROM "+from, args...).Scan(&got); err != nil || got != want {
					t.Errorf("%s: got %d, want %d, error %v", from, got, want, err)
				}
			}
			for _, table := range []string{"conversation_messages", "runs", "agent_activity", "agent_sessions", "agent_folder_sources", "agent_folder_git_pulls", "agent_skills"} {
				count(0, table+" WHERE agent_id=$1", id)
			}
			for _, table := range []string{"ev.run_tool_events", "tool_images", "model_calls", "permission_requests", "background_tasks"} {
				count(0, table+" WHERE run_id=$1", run.ID)
			}
			for _, table := range []string{"agent_folder_files", "agent_folder_legacy_applied", "agent_skill_files"} {
				count(0, table)
			}
			count(0, "ev.lifecycle_events WHERE agent_id=$1 AND task_id IS NULL AND inbox_message_id IS NULL", id)
			count(0, "message_images WHERE task_id IS NULL")
			count(0, "blobs WHERE sha256 IN ($1,$2,$3,$4)", chat, tool, folder, skill)
			count(1, "blobs WHERE sha256=$1", shared)
			count(1, "agents WHERE id=$1 AND deleted_at IS NOT NULL", id)
			wantOther := 1
			if mode == "project" {
				wantOther = 0
			}
			count(wantOther, "runs WHERE agent_id=$1", manager.ID)
			count(2, "inbox_messages WHERE reminder_run_id IS NULL")
			count(1, "inbox_attachments WHERE message_id=$1", message)
			count(1, "message_images WHERE inbox_message_id=$1", message)
			count(1, "message_images WHERE task_id=$1 AND inbox_message_id IS NULL", task)
			count(2, "ev.lifecycle_events WHERE agent_id=$1 AND (task_id IS NOT NULL OR inbox_message_id IS NOT NULL)", id)
			for _, table := range []string{"task_records", "task_instances", "task_turns", "task_archives", "task_artifacts", "tool_images", "model_calls"} {
				count(1, table)
			}
			count(1, "usage_records WHERE agent_id=$1 AND run_id IS NULL AND task_id IS NULL AND total=188", id)
			count(1, "usage_records WHERE task_turn_id=$1 AND total=32", turn)
			stats, err := s.Stats(ctx, store.ScopeFilter{}, seed.base, seed.at(time.Hour), time.Hour)
			if err != nil || stats.Tokens.Totals.Total != 220 || stats.Tokens.Series[0] != 220 || len(stats.Tokens.ByModel) != 1 || stats.Tokens.ByModel[0].Total != 220 ||
				stats.ByOrigin.Totals != (store.StatsOriginTokens{Other: 188, Task: 32}) || len(stats.Context.Agents) != 0 {
				t.Fatalf("stats after deletion: %+v, %v", stats, err)
			}
			usage, err := s.UsageSummary(ctx, store.ScopeFilter{}, nil, nil)
			if err != nil || len(usage) != 1 || !usage[0].AgentDeleted || usage[0].AgentID != id || usage[0].UsageTotals != (store.UsageTotals{Calls: 2, Input: 112, Output: 57, CacheRead: 45, CacheWrite: 6, Total: 220}) {
				t.Fatalf("usage after deletion: %+v, %v", usage, err)
			}
		})
	}
}
