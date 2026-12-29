import { lazy, Suspense, useMemo } from 'react'
import { CodeView } from '@/features/folders/CodeView'
import { Pending } from '@/features/folders/FolderContent'
import { t } from '@/i18n'
import { viewerKind, type ViewerKind, type ViewerProps } from '../types'
import { CsvViewer } from './CsvViewer'
import { HtmlViewer } from './HtmlViewer'
import { MarkdownViewer } from './MarkdownViewer'
import { ImageViewer, MediaViewer } from './MediaViewers'
import { fileText } from './text'
import { useFileBytes } from './use-file-bytes'
import { ViewerNote } from './ViewerNote'

// pdf.js is large, so it loads with the first PDF. When it cannot be loaded (the server was updated meanwhile), only the PDF has a note.
const PdfViewer = lazy(() =>
  import('./PdfViewer').then(
    (module) => ({ default: module.PdfViewer }),
    () => ({ default: () => <ViewerNote>{t.fileViewers.failed}</ViewerNote> }),
  ),
)

// The drawing editor is large too.
const DrawingFileViewer = lazy(() =>
  import('./DrawingFileViewer').then(
    (module) => ({ default: module.DrawingFileViewer }),
    () => ({ default: () => <ViewerNote>{t.fileViewers.failed}</ViewerNote> }),
  ),
)

// The inside of the panel for one file: it takes the height that is left in a flex column and scrolls by itself.
export function FileBody({ file, revision, mode }: ViewerProps) {
  const kind = viewerKind(file.path)
  let body = <LoadedFile key={file.rawURL} file={file} revision={revision} mode={mode} kind={kind} />
  if (kind === 'html' && mode === 'preview') body = <HtmlViewer key={file.rawURL} file={file} revision={revision} />
  if (kind === 'video' || kind === 'audio') body = <MediaViewer key={`${file.rawURL}\n${revision}`} file={file} kind={kind} />
  return (
    <div data-file-body={kind ?? ''} className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {body}
    </div>
  )
}

// The kinds the console shows itself, from the bytes of the file.
function LoadedFile({ file, revision, mode, kind }: ViewerProps & { kind: ViewerKind | null }) {
  const { bytes, failed } = useFileBytes(file.rawURL, revision)
  if (!bytes) return failed ? <ViewerNote>{t.fileViewers.failed}</ViewerNote> : <Pending />
  if (kind === 'image') return <ImageViewer file={file} bytes={bytes} />
  if (kind === 'pdf') return <Suspense fallback={<Pending />}><PdfViewer file={file} bytes={bytes} /></Suspense>
  return <TextFile file={file} revision={revision} mode={mode} kind={kind} bytes={bytes} />
}

function TextFile({ file, revision, mode, kind, bytes }: ViewerProps & { kind: ViewerKind | null; bytes: ArrayBuffer }) {
  const text = useMemo(() => fileText(bytes), [bytes])
  if (text === null) return <ViewerNote>{t.fileViewers.notText}</ViewerNote>
  if (text.trim() === '') return <ViewerNote>{t.fileViewers.empty}</ViewerNote>
  if (kind === 'drawing') return <Suspense fallback={<Pending />}><DrawingFileViewer text={text} name={file.name} /></Suspense>
  if (mode === 'preview' && kind === 'csv') return <CsvViewer file={file} text={text} />
  if (mode === 'preview' && kind === 'markdown') return <MarkdownViewer file={file} revision={revision} text={text} size={bytes.byteLength} />
  return <CodeView path={file.path} text={text} />
}
