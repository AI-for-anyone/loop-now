-- +goose Up
-- Reason codes (reasonCode of TaskSummary and TaskNodeRun in api/openapi.yaml) name what happened when the platform
-- wrote a task's or a node's reason, so the console can say it in the reader's language. Reasons written before have
-- none: give the task and each of its nodes the code its reason's text tells, in today's English or in the Chinese the
-- server wrote before 2026-11-16. An Agent's own words, and platform texts that cannot be told apart from them (a
-- step's inputs that could not be filled), stay without one and show as written. Recorded events and action responses
-- keep what they said then.
CREATE TEMP TABLE reason_texts (
    match TEXT NOT NULL CHECK (match IN ('exact', 'prefix', 'like')),
    text  TEXT NOT NULL,
    code  TEXT NOT NULL
);
INSERT INTO reason_texts (match, text, code) VALUES
    ('exact', 'The node was running when the server restarted. Retry the current node or cancel the task.', 'server_restarted'),
    ('exact', '服务重启时节点正在执行，请重试当前节点或取消任务', 'server_restarted'),
    ('exact', 'Stopped by a person.', 'stopped_by_person'),
    ('exact', '已被人停止', 'stopped_by_person'),
    ('exact', 'This step''s CLI session was lost: its session file, or the CLI''s own record of the session, no longer exists. Retry starts the step in a new session.', 'session_lost'),
    ('exact', 'The node run ended abnormally. Any submitted result is kept, but the task does not advance.', 'run_failed'),
    ('exact', '节点执行异常结束，已提交的结果保留但不推进', 'run_failed'),
    ('exact', 'The node''s turn ended without submitting a result or leaving an open question.', 'turn_ended_without_result'),
    ('exact', '节点轮次结束但未提交结果，也没有等待中的问题', 'turn_ended_without_result'),
    ('exact', 'The resumed turn has no valid submission of its own. The existing output is kept, but the node does not advance.', 'resumed_turn_without_submission'),
    ('exact', '恢复回合缺少本轮有效提交，保留已有输出但不推进节点', 'resumed_turn_without_submission'),
    ('prefix', 'edgeId: ', 'exit_not_allowed'),
    ('exact', 'The task reached its limit of node visits.', 'visit_limit_reached'),
    ('exact', '任务节点访问次数达到上限', 'visit_limit_reached'),
    ('exact', 'Could not prepare the task fork or its directories.', 'preparation_failed'),
    ('exact', '任务分叉或目录准备失败', 'preparation_failed'),
    ('prefix', 'Could not create the task''s worktree: ', 'workspace_failed'),
    ('prefix', 'Could not copy the task''s folder: ', 'workspace_failed'),
    ('prefix', 'Could not create the branch''s worktree: ', 'workspace_failed'),
    ('prefix', 'Could not copy the task''s folder for the branch: ', 'workspace_failed'),
    ('like', 'Plugin % blocked the node from starting: %', 'plugin_blocked'),
    ('like', '插件 % 阻止节点开始：%', 'plugin_blocked');

UPDATE task_records SET document = json_set(document, '$.view.task.reasonCode', (
    SELECT r.code FROM reason_texts r
    WHERE (r.match = 'exact' AND task_records.document->>'$.view.task.reason' = r.text)
       OR (r.match = 'prefix' AND substr(task_records.document->>'$.view.task.reason', 1, length(r.text)) = r.text)
       OR (r.match = 'like' AND task_records.document->>'$.view.task.reason' LIKE r.text)
    LIMIT 1))
WHERE EXISTS (
    SELECT 1 FROM reason_texts r
    WHERE (r.match = 'exact' AND task_records.document->>'$.view.task.reason' = r.text)
       OR (r.match = 'prefix' AND substr(task_records.document->>'$.view.task.reason', 1, length(r.text)) = r.text)
       OR (r.match = 'like' AND task_records.document->>'$.view.task.reason' LIKE r.text));

UPDATE task_records SET document = json_set(document, '$.view.nodes', (
    SELECT json_group_array(CASE WHEN n.code IS NULL THEN json(n.value) ELSE json_set(n.value, '$.reasonCode', n.code) END ORDER BY n.key)
    FROM (
        SELECT e.key, e.value, (
            SELECT r.code FROM reason_texts r
            WHERE (r.match = 'exact' AND e.value->>'reason' = r.text)
               OR (r.match = 'prefix' AND substr(e.value->>'reason', 1, length(r.text)) = r.text)
               OR (r.match = 'like' AND e.value->>'reason' LIKE r.text)
            LIMIT 1) AS code
        FROM json_each(task_records.document, '$.view.nodes') e
    ) n))
WHERE EXISTS (
    SELECT 1 FROM json_each(task_records.document, '$.view.nodes') e, reason_texts r
    WHERE (r.match = 'exact' AND e.value->>'reason' = r.text)
       OR (r.match = 'prefix' AND substr(e.value->>'reason', 1, length(r.text)) = r.text)
       OR (r.match = 'like' AND e.value->>'reason' LIKE r.text));

DROP TABLE reason_texts;

-- +goose Down
UPDATE task_records SET document = json_remove(document, '$.view.task.reasonCode')
WHERE json_type(document, '$.view.task.reasonCode') IS NOT NULL;
UPDATE task_records SET document = json_set(document, '$.view.nodes', (
    SELECT json_group_array(json_remove(e.value, '$.reasonCode') ORDER BY e.key)
    FROM json_each(task_records.document, '$.view.nodes') e))
WHERE EXISTS (SELECT 1 FROM json_each(task_records.document, '$.view.nodes') e WHERE json_type(e.value, '$.reasonCode') IS NOT NULL);
