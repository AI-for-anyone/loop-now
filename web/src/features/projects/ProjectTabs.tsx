import type { Schemas } from '@/api/client'
import { tasksPath } from '@/api/tasks'
import { HeaderTabs } from '@/components/HeaderTabs'
import { t } from '@/i18n'
import { projectBase, projectSettingsPath } from '@/lib/scope'

// Top-bar segmented tabs shared across a project's four views: Overview, Tasks, Folder, and Settings.
export function ProjectTabs({ project, className }: { project: Pick<Schemas['Project'], 'name'>; className?: string }) {
  const copy = t.projects.home
  return (
    <HeaderTabs
      aria-label={copy.tabsLabel(project.name)}
      data-project-tabs=""
      className={className}
      items={[
        { key: 'overview', label: copy.tabs.overview, to: projectBase(project.name), end: true },
        { key: 'tasks', label: copy.tabs.tasks, to: tasksPath(project.name) },
        { key: 'folder', label: copy.tabs.folder, to: `${projectBase(project.name)}/folder` },
        { key: 'settings', label: copy.tabs.settings, to: projectSettingsPath(project) },
      ]}
    />
  )
}
