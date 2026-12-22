import { t } from '@/i18n'
import { viewerKind, type ViewerProps } from '../types'

// The inside of the panel for one file: it takes the height that is left in a flex column and scrolls by itself. A placeholder for every
// kind until the viewers are built.
export function FileBody({ file, revision, mode }: ViewerProps) {
  return (
    <div
      data-file-body={viewerKind(file.path) ?? ''}
      data-mode={mode}
      data-revision={revision}
      className="flex min-h-0 flex-1 items-center justify-center p-8 text-center text-[13.5px] text-ink-500"
    >
      {t.fileViewers.placeholder(file.name)}
    </div>
  )
}
