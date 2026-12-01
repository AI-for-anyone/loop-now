-- +goose Up
-- Task numbers come from one counter for the whole instance instead of one per project (projects.last_task_number), so
-- tasks created from now on have numbers unique across projects. The counter is the sequences row
-- 'task_records.number' and starts at the highest number any project ever gave: the project counters remember deleted
-- tasks, and deleted projects keep theirs. Existing tasks keep their numbers, so two older tasks of different projects
-- may share one; the number stays unique within a project (task_records_project_number).
INSERT INTO sequences (name, value)
SELECT 'task_records.number', max(coalesce((SELECT max(last_task_number) FROM projects), 0), coalesce((SELECT max(number) FROM task_records), 0));
ALTER TABLE projects DROP COLUMN last_task_number;

-- +goose Down
-- Every project counts on from the instance counter, so no project gives a number it, or any other project, gave
-- before.
ALTER TABLE projects ADD COLUMN last_task_number INTEGER NOT NULL DEFAULT 0 CHECK (last_task_number >= 0);
UPDATE projects SET last_task_number = (SELECT value FROM sequences WHERE name = 'task_records.number');
DELETE FROM sequences WHERE name = 'task_records.number';
