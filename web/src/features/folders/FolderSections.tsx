import { useMemo, useState } from 'react'
import { useSearchParams } from 'react-router'
import { folderSource } from '@/api/folders'
import { useContextInfo } from '@/api/queries'
import { useAgentContext } from '@/features/agents/agent-context'
import { usePageAddress } from '@/features/file-panel/page-address'
import { useReportUnsaved } from '@/features/prompts/draft-navigation'
import { ProjectTabs } from '@/features/projects/ProjectTabs'
import { useScope } from '@/features/projects/scope-context'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { Sheet } from '@/components/Sheet'
import { PageFrame, PageHeader } from '@/components/PageHeader'
import { projectBase } from '@/lib/scope'
import { t } from '@/i18n'
import { folderPath } from './folder-source'
import { FileManager } from './FileManager'

// The Agent's Folder: its one and only folder, both its working directory and its own context. A full-bleed 2-pane explorer in the panel
// beside the conversation, or on a page of its own on a phone. On narrow screens it uses a bounded height and scrolls with the page; from
// the nav breakpoint upward it fills the height there is.
export function AgentFolderTab() {
  const { agent } = useAgentContext()
  const context = useContextInfo()
  const { search, visit } = usePageAddress()
  const path = folderPath(search.get('path') ?? '') || undefined
  const source = useMemo(() => folderSource({ kind: 'agent', agentId: agent.id }), [agent.id])
  // Every link to a place in the folder opens the folder anew there, also while it is open. A file with unsaved changes would be lost with
  // that, so then it asks first.
  const link = path === undefined ? '' : visit
  const [opened, setOpened] = useState({ link, path })
  const [declined, setDeclined] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)
  useReportUnsaved(dirty)
  const asked = link !== opened.link && link !== declined
  if (asked && !dirty) setOpened({ link, path })
  return (
    <>
      <FileManager
        key={opened.link}
        variant="sheet"
        source={source}
        initialPath={opened.path}
        rootLabel={t.folders.rootLabel.agent(agent.name)}
        note={t.folders.agent.intro(agent.name)}
        limits={context.data?.limits.textEdit}
        maxUpload={context.data?.limits.maxFolderUpload}
        className="h-[clamp(28rem,80dvh,56rem)] nav:h-full"
        onDirtyChange={setDirty}
      />
      <ConfirmDialog
        open={asked && dirty}
        onOpenChange={(open) => !open && setDeclined(link)}
        title={t.folders.file.discardTitle}
        body={t.folders.file.discardBody}
        confirmLabel={t.folders.file.discard}
        destructive
        onConfirm={() => setOpened({ link, path })}
      />
    </>
  )
}

// Shared folder embedded inside project settings and global settings: one sentence of explanation plus a compact 2-pane file manager
// (no Pull from Git). ?path= opens it at a directory (a directory link in a reply).
export function ContextFolderBody({ scope }: { scope: { kind: 'project'; projectId: string } | { kind: 'global' } }) {
  const context = useContextInfo()
  const [searchParams] = useSearchParams()
  const initialPath = folderPath(searchParams.get('path') ?? '') || undefined
  const source = useMemo(() => folderSource(scope), [scope.kind === 'project' ? scope.projectId : 'global']) // eslint-disable-line react-hooks/exhaustive-deps
  const copy = t.folders[scope.kind]
  return (
    <>
      <p className="text-[13.5px] text-ink-700">{copy.intro}</p>
      <FileManager
        key={initialPath ?? ''}
        variant="panel"
        source={source}
        initialPath={initialPath}
        rootLabel={t.folders.rootLabel[scope.kind]}
        limits={context.data?.limits.textEdit}
        maxUpload={context.data?.limits.maxFolderUpload}
        className="h-[clamp(30rem,70dvh,50rem)]"
      />
    </>
  )
}

// The page opened by Project folder in the sidebar: the folder shared by the Agents in the project. The header is the shared page
// title (breadcrumbs, title and description); the folder fills the sheet below in the same 2-pane explorer layout. ?path= opens it
// at a directory (a directory link in a reply).
export function ProjectFolderPage() {
  const scope = useScope()
  const context = useContextInfo()
  const [searchParams] = useSearchParams()
  const initialPath = folderPath(searchParams.get('path') ?? '') || undefined
  const project = scope.kind === 'project' ? scope.project : null
  const projectId = project?.id ?? null
  const source = useMemo(() => (projectId ? folderSource({ kind: 'project', projectId }) : null), [projectId])
  if (!source || !project) return null
  return (
    <PageFrame className="nav:overflow-hidden">
      <PageHeader
        crumbs={[{ label: project.name, to: projectBase(project.name) }]}
        title={t.folders.project.title}
        actions={<ProjectTabs project={project} />}
      >
        <span>{t.folders.project.intro}</span>
      </PageHeader>
      <Sheet className="h-[clamp(28rem,80dvh,56rem)] shrink-0 nav:h-auto nav:min-h-0 nav:flex-1 nav:shrink">
        <FileManager
          key={`${projectId}\0${initialPath ?? ''}`}
          variant="sheet"
          source={source}
          initialPath={initialPath}
          rootLabel={t.folders.rootLabel.project}
          limits={context.data?.limits.textEdit}
          maxUpload={context.data?.limits.maxFolderUpload}
          className="h-full"
        />
      </Sheet>
    </PageFrame>
  )
}
