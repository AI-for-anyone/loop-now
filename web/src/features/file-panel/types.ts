import { classifyFileCardKind } from '@/features/chat/file-cards'
import { isReplyImagePath, type ReplyFolderContext } from '@/features/chat/local-images'
import { isDrawingFile } from '@/features/drawings/is-drawing-file'
import { extensionOf, languageOf, nameOf } from '@/features/folders/folder-source'

// The file panel shows the files a reply names beside the conversation. This file is what its two halves share: the panel (tabs, tools,
// refresh) and the viewers (what a file looks like inside it, in viewers/).

export type ViewerKind = 'markdown' | 'html' | 'code' | 'image' | 'video' | 'audio' | 'pdf' | 'csv' | 'drawing'

// Text files that are known by their whole name.
const TEXT_NAMES = new Set(['makefile', 'dockerfile', 'license', 'notice', 'readme', '.gitignore', '.env'])

// What shows a file, by its name; null when the panel has no viewer for it and it opens in the browser (an archive, an Office file, an
// unknown extension).
export function viewerKind(path: string): ViewerKind | null {
  if (isReplyImagePath(path)) return 'image'
  if (isDrawingFile(path)) return 'drawing'
  const name = nameOf(path)
  const extension = extensionOf(name)
  const kind = classifyFileCardKind(path)
  switch (kind) {
    case 'markdown':
    case 'pdf':
    case 'video':
    case 'audio':
      return kind
    case 'webpage':
      return 'html'
    case 'table':
      return extension === 'csv' || extension === 'tsv' ? 'csv' : null
    case 'text':
      return 'code'
    case 'code':
      return extension === 'wasm' ? null : 'code'
    default:
      return languageOf(path) || TEXT_NAMES.has(name.toLowerCase()) ? 'code' : null
  }
}

// The kinds that can be shown rendered or as their source; every other kind has one way and always gets mode 'preview'.
export const hasSource = (kind: ViewerKind | null): boolean => kind === 'markdown' || kind === 'html' || kind === 'csv'

export interface PanelFile {
  // The reply path: relative to the reply's own folder, or absolute inside one of its further folders (ReplyFolderContext.others).
  path: string
  name: string
  // The file's bytes as a download.
  contentURL: string
  // The file as itself, sandboxed: what "open in browser" opens and a frame, picture or player loads. It is also the file's identity: two
  // replies can name one file by different paths, and it is one tab.
  rawURL: string
  // What the link had after the path (?query, #section), or ''. Not part of the identity.
  suffix: string
  // The console page that shows the file in its folder; undefined when the folder has none.
  folderLink?: string
  // The preview limit (Context.limits.textEdit.maxBytes). Video and audio have none: they stream.
  maxBytes: number
  // The folders of the reply that named the file. A document's relative links and pictures start at its own directory (parentOf(path)) and
  // open through these. The object is rebuilt when a query settles, so nothing should load again because it changed.
  folder: ReplyFolderContext
}

// The panel's file for a file a reply names, or null when it opens in the browser: no viewer, or a folder without a raw view.
export function panelFile(folder: ReplyFolderContext, path: string, suffix = ''): PanelFile | null {
  const rawURL = viewerKind(path) ? folder.rawURL?.(path) : undefined
  if (!rawURL) return null
  return {
    path,
    name: nameOf(path),
    contentURL: folder.contentURL(path),
    rawURL,
    suffix,
    folderLink: folder.folderLink?.(path),
    maxBytes: folder.maxBytes,
    folder,
  }
}

export interface ViewerProps {
  file: PanelFile
  // Changes when the file has to be loaded again (it changed on disk, or the person asked for a reload); the text itself means nothing.
  // A viewer keeps the old content, and where it was scrolled to, until the new one is there.
  revision: string
  mode: 'preview' | 'source'
}
