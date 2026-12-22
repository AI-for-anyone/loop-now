import { useQuery } from '@tanstack/react-query'
import { ExternalLinkIcon } from 'lucide-react'
import type { Schemas } from '@/api/client'
import { isWindowsPath, projectLocalDirectoryRawURL } from '@/api/folders'
import { getProjectLocalDirectories, localModeKeys } from '@/api/local-mode'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { PageFrame } from '@/features/file-panel/viewers/HtmlViewer'
import { t } from '@/i18n'
import type { FirstRunDone } from './done-marker'

const copy = t.onboarding.page

// The page's path in a folder, with the folder's own separator (a backslash in a Windows folder).
function inFolder(folder: string, page: string): string {
  return isWindowsPath(folder) ? `${folder.replace(/\\+$/, '')}\\${page.replace(/\//g, '\\')}` : `${folder.replace(/\/+$/, '')}/${page}`
}

// Where the page is on this computer: in the project's folder (its first local directory that exists), as the Guide said. gone: the
// project's folders are known and none of them is there (moved or deleted), so there is no page to show.
function usePagePath(project: Schemas['Project'] | undefined, page: string): { path: string | null; gone: boolean } {
  const directories = useQuery({
    queryKey: localModeKeys.projectDirectories(project?.id ?? ''),
    queryFn: () => getProjectLocalDirectories(project!.id),
    enabled: Boolean(project),
  })
  const folder = directories.data?.directories.find((directory) => directory.status === 'ok')?.path
  return { path: folder ? inFolder(folder, page) : null, gone: directories.isError || (directories.isSuccess && !folder) }
}

// Whether the file is there: the first byte of it, read the way the frame reads it.
function usePageThere(url: string | null) {
  return useQuery({
    queryKey: ['first-run-page', url],
    queryFn: async () => (await fetch(url!, { headers: { Range: 'bytes=0-0' } })).ok,
    enabled: url !== null,
    retry: false,
  })
}

// The page the hello world task wrote, opened in Loop Now: a drawer beside the Guide's conversation (the whole screen on a phone) with
// the page in the file panel's frame. The file is served sandboxed (GET /projects/{projectId}/local-directories/raw/{path}), so it can
// never act as the console.
export function PagePreview({ done, project, open, onOpenChange }: { done: FirstRunDone; project: Schemas['Project'] | undefined; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { path, gone } = usePagePath(project, done.page)
  const url = project && path ? projectLocalDirectoryRawURL(project.id, path) : null
  const there = usePageThere(open ? url : null)
  const name = done.page.split('/').at(-1) ?? done.page
  const missing = there.data === false || there.isError || (open && (project === undefined || gone))
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent aria-describedby={undefined} className="md:max-w-[min(680px,56vw)]">
        <SheetHeader className="gap-2 px-4 pt-3 pb-3 sm:px-5">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <SheetTitle className="min-w-0 truncate text-[16px]">{name}</SheetTitle>
            {done.task !== null && <Badge tone="success">{copy.task(done.task)}</Badge>}
          </div>
          {path && <SheetDescription className="truncate font-mono text-[12px]">{path}</SheetDescription>}
          {url && !missing && (
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" size="xs" asChild>
                <a href={url} target="_blank" rel="noreferrer">
                  <ExternalLinkIcon aria-hidden="true" />
                  {copy.newTab}
                </a>
              </Button>
            </div>
          )}
        </SheetHeader>
        <SheetBody className="bg-surface-subtle p-3 sm:p-3">
          {missing ? (
            <p role="alert" className="text-[13.5px] text-ink-700">{copy.missing}</p>
          ) : (
            url && (
              <PageFrame
                title={copy.label(name)}
                src={url}
                className="min-h-[420px] rounded-card border border-hairline-strong bg-white shadow-surface"
              />
            )
          )}
        </SheetBody>
      </SheetContent>
    </Sheet>
  )
}
