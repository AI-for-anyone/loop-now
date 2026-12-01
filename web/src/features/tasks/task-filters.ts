// Shared desktop table grid tracks so header and rows stay aligned across all desktop widths: the project's tasks page,
// and the all-projects page, which adds a project column and switches to the grid by its container's width.
export const TASK_GRID = 'sm:grid sm:grid-cols-[48px_minmax(0,1fr)_96px_116px_136px_84px] sm:items-center sm:gap-x-4'
export const ALL_TASKS_GRID =
  '@[780px]:grid @[780px]:grid-cols-[48px_minmax(0,1fr)_124px_96px_116px_136px_84px] @[780px]:items-center @[780px]:gap-x-3'
