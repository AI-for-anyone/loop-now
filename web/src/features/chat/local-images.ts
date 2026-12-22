import { useEffect, useState } from 'react'
import { extensionOf, nameOf } from '@/features/folders/folder-source'
import { blobToImageUrl } from '@/features/images/blob-url'

// Default preview limit (20 MiB, matching LOOP_NOW_TEXT_EDIT_MAX on the server) until Context.limits loads.
export const DEFAULT_IMAGE_PREVIEW_MAX_BYTES = 20 << 20

// One folder a reply's paths can open files in, by paths relative to it.
export interface ReplyFolderTarget {
  // Folder content API URL for a validated folder-relative path (raw bytes, same checks as the Folder tab).
  contentURL: (relativePath: string) => string
  // Sandboxed raw file URL for opening one file in a new browser tab.
  rawURL?: (relativePath: string) => string
  // Console URL that opens a directory in the folder's page; omitted for folders without one (task node folders, task workspaces,
  // local directories), and undefined for a path whose folder has none.
  folderLink?: (relativePath: string) => string | undefined
  // Check whether a folder-relative path is a directory; omitted when entries cannot be listed (e.g. task node folders).
  checkDirectory?: (relativePath: string, signal?: AbortSignal) => Promise<'dir' | 'not-dir' | 'missing'>
}

// A further folder a reply may point into besides its own: the project context folder (the global one for a platform Agent), the
// project's local directories, the task workspace a step works in.
export interface ReplyOtherFolder extends ReplyFolderTarget {
  // Absolute path(s) of the folder on this computer: FolderLocation.path and realPath, or a local directory's path.
  roots: readonly string[]
  rawURL: (relativePath: string) => string
  // Where a bare relative name is also looked for: 'before' the reply's own folder (the task workspace, a step CLI's working
  // directory) or 'after' it (the context folder). Omitted: only absolute paths reach this folder.
  relativeNames?: 'before' | 'after'
}

export interface ReplyFolderContext extends ReplyFolderTarget {
  // Absolute path(s) of the Agent's (or task instance's) folder on this computer: FolderLocation.path and FolderLocation.realPath.
  roots: readonly string[]
  // True once the folder locations have resolved (or were provided statically); while false, absolute paths wait before marking
  // outside, and file checks wait.
  rootsReady?: boolean
  // Maximum file size in bytes allowed for preview (Context.limits.textEdit.maxBytes).
  maxBytes: number
  // Further folders, in lookup order. A path inside one of them is kept as its absolute path (a "reply path"); contentURL, rawURL and
  // folderLink above take such a path too and open it in its folder (see withOtherFolders).
  others?: readonly ReplyOtherFolder[]
  // Set for a document (a Markdown file shown in the file panel) instead of a reply: the reply path of the directory it is in ('' for the
  // folder's root). Its relative links and pictures start there, and its text gets no links and no cards. revision changes when its
  // pictures are to be loaded again.
  document?: { directory: string; revision: string }
}

// The absolute paths of a reply's further folders, for matching paths in its text.
export const otherRootsOf = (folder: Pick<ReplyFolderContext, 'others'>): readonly string[] =>
  (folder.others ?? []).flatMap((other) => other.roots)

// A reply path is relative to the reply's own folder, or absolute (with / separators) inside one of its further folders.
export const isAbsoluteReplyPath = (path: string) => path.startsWith('/') || /^[a-zA-Z]:\//.test(path)

// The folder a reply path opens in and the path within it: an absolute path goes to the further folder with the most specific root that
// contains it ('' for that folder itself; one folder may lie inside another, as an Agent's working folder in a local directory); any
// other path is the reply's own. null for an absolute path in none of them.
export function replyPathTarget(
  folder: ReplyFolderContext,
  path: string,
): { folder: ReplyFolderTarget; path: string; other?: ReplyOtherFolder } | null {
  if (!isAbsoluteReplyPath(path)) return { folder, path }
  const candidate = normalizeAbsoluteForMatch(path)
  if (!candidate) return null
  let best: { other: ReplyOtherFolder; path: string; length: number } | null = null
  for (const other of folder.others ?? []) {
    for (const root of other.roots) {
      const norm = normalizeAbsoluteForMatch(root)
      if (!norm || (best && best.length >= norm.key.length)) continue
      if (candidate.key === norm.key) {
        best = { other, path: '', length: norm.key.length }
        continue
      }
      if (!candidate.key.startsWith(`${norm.key}/`)) continue
      const rel = normalizeRelativePath(candidate.normalized.slice(norm.normalized.length + 1))
      if (rel) best = { other, path: rel, length: norm.key.length }
    }
  }
  return best ? { folder: best.other, path: best.path, other: best.other } : null
}

// The reply folder with its further folders: contentURL, rawURL and folderLink open a reply path in the folder it belongs to;
// checkDirectory stays the own folder's (probes find a path's folder with replyPathTarget). rootsReady is false until both the own
// folder and the further folders are known.
export function withOtherFolders(
  own: ReplyFolderContext,
  others: readonly ReplyOtherFolder[],
  othersReady: boolean,
): ReplyFolderContext {
  const rootsReady = (own.rootsReady ?? true) && othersReady
  if (others.length === 0) return { ...own, rootsReady }
  const context: ReplyFolderContext = { ...own, rootsReady, others }
  const route = (path: string) => (isAbsoluteReplyPath(path) ? replyPathTarget(context, path) : null)
  context.contentURL = (path) => {
    const target = route(path)
    return target ? target.folder.contentURL(target.path) : own.contentURL(path)
  }
  if (own.rawURL) {
    const ownRaw = own.rawURL
    context.rawURL = (path) => {
      const target = route(path)
      return target?.folder.rawURL ? target.folder.rawURL(target.path) : ownRaw(path)
    }
  }
  if (own.folderLink || others.some((other) => other.folderLink)) {
    context.folderLink = (path) => {
      if (!isAbsoluteReplyPath(path)) return own.folderLink?.(path)
      const target = route(path)
      return target?.folder.folderLink?.(target.path)
    }
  }
  return context
}

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
}

export function mimeTypeForImagePath(path: string): string | null {
  return MIME_BY_EXT[extensionOf(nameOf(path))] ?? null
}

export function isReplyImagePath(path: string): boolean {
  return mimeTypeForImagePath(path) !== null
}

export type ReplyMediaKind = 'video' | 'audio'

const VIDEO_EXTS = new Set(['mp4', 'webm', 'm4v', 'mov', 'ogv'])
const AUDIO_EXTS = new Set(['mp3', 'wav', 'ogg', 'oga', 'm4a', 'aac', 'flac', 'opus'])

// Video and audio files a reply shows in the browser's own player (streamed from the raw file view by byte ranges).
export function replyMediaKind(path: string): ReplyMediaKind | null {
  const ext = extensionOf(nameOf(path))
  if (VIDEO_EXTS.has(ext)) return 'video'
  if (AUDIO_EXTS.has(ext)) return 'audio'
  return null
}

// Resolve a folder-relative path's . and .. segments; returns 'root' for '.' / './', a POSIX relative path when inside, or null
// when empty, containing NUL, absolute, or escaping above the root.
export function normalizeRelativeOrRoot(raw: string): string | 'root' | null {
  if (!raw || raw.includes('\0')) return null
  const unified = raw.replace(/\\/g, '/')
  if (unified.startsWith('/') || /^[a-zA-Z]:/.test(unified)) return null
  const stack: string[] = []
  let sawDot = false
  for (const part of unified.split('/')) {
    if (part === '') continue
    if (part === '.') {
      sawDot = true
      continue
    }
    if (part === '..') {
      if (stack.length === 0) return null
      stack.pop()
      sawDot = true
    } else {
      stack.push(part)
    }
  }
  if (stack.length > 0) return stack.join('/')
  return sawDot ? 'root' : null
}

// Resolve a folder-relative path's . and .. segments; returns null when empty, root, containing NUL, or escaping above the root.
export function normalizeRelativePath(raw: string): string | null {
  const result = normalizeRelativeOrRoot(raw)
  return result && result !== 'root' ? result : null
}

export function decodePercent(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

// Unwrap a file:// URL into a filesystem path (handling file:///..., file://localhost/..., Windows file:///C:/..., and percent-encoding).
export function stripFileUrl(raw: string): string | null {
  const match = /^file:\/\/(?:localhost)?(\/.*)$/i.exec(raw)
  if (!match) return null
  let path = decodePercent(match[1]!.replace(/[?#].*$/, ''))
  if (/^\/[a-zA-Z]:\//.test(path)) path = path.slice(1)
  return path
}

interface NormalizedAbsolute {
  // Normalized path with / separators, no trailing slash, and . / .. resolved.
  normalized: string
  // Match key: same as normalized on POSIX; drive letter lowercased on Windows.
  key: string
}

function normalizeAbsoluteForMatch(raw: string): NormalizedAbsolute | null {
  if (!raw || raw.includes('\0')) return null
  const unified = raw.replace(/\\/g, '/')
  let prefix: string
  let keyPrefix: string
  let rest: string
  const win = /^([a-zA-Z]:)(\/.*)$/.exec(unified)
  if (win) {
    prefix = win[1]!
    keyPrefix = prefix.toLowerCase()
    rest = win[2]!
  } else if (unified.startsWith('/')) {
    prefix = ''
    keyPrefix = ''
    rest = unified
  } else {
    return null
  }
  const stack: string[] = []
  for (const part of rest.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      stack.pop()
    } else {
      stack.push(part)
    }
  }
  if (stack.length === 0) return null
  const suffix = '/' + stack.join('/')
  return { normalized: prefix + suffix, key: keyPrefix + suffix }
}

// If raw is an absolute path (or file:// URL) in the reply's folders, the folder with the most specific root that holds it decides
// (the own folder on a tie; one may lie inside another, as a working folder inside the Agent's own folder): inside or equal to one of
// roots, its normalized folder-relative POSIX path (or 'root' when equal to a root itself); inside or equal to one of others (the
// further folders' roots), the normalized absolute path itself (a reply path, see ReplyFolderContext.others); else null.
export function resolveAbsoluteOrRoot(raw: string, roots: readonly string[], others: readonly string[] = []): string | 'root' | null {
  const trimmed = raw.trim()
  if (!trimmed || (roots.length === 0 && others.length === 0)) return null
  const unwrapped = stripFileUrl(trimmed) ?? trimmed
  const candidate = normalizeAbsoluteForMatch(unwrapped)
  if (!candidate) return null

  const holds = (root: NormalizedAbsolute) => candidate.key === root.key || candidate.key.startsWith(`${root.key}/`)
  const normalize = (list: readonly string[]) =>
    list.map(normalizeAbsoluteForMatch).filter((item): item is NormalizedAbsolute => item !== null && holds(item))
  const own = normalize(roots).sort((a, b) => b.key.length - a.key.length)
  const further = Math.max(-1, ...normalize(others).map((root) => root.key.length))

  for (const root of own) {
    if (root.key.length < further) break
    if (candidate.key === root.key) return 'root'
    const clean = normalizeRelativePath(candidate.normalized.slice(root.normalized.length + 1))
    if (clean) return clean
  }
  return further >= 0 ? candidate.normalized : null
}

// If raw is an absolute path (or file:// URL) strictly inside one of roots, return its normalized folder-relative POSIX path (inside
// one of others, its normalized absolute path); else null.
export function resolveAbsoluteInsideRoots(raw: string, roots: readonly string[], others: readonly string[] = []): string | null {
  const result = resolveAbsoluteOrRoot(raw, roots, others)
  return result && result !== 'root' ? result : null
}

export function resolveAbsoluteLocalImage(raw: string, roots: readonly string[], others: readonly string[] = []): string | null {
  const rel = resolveAbsoluteInsideRoots(raw, roots, others)
  return rel && isReplyImagePath(rel) ? rel : null
}

export type MarkdownImageSource =
  | { kind: 'external' }
  | { kind: 'local'; relativePath: string }
  | { kind: 'local-media'; relativePath: string; media: ReplyMediaKind }
  | { kind: 'blocked' }

function embeddable(rel: string | null): MarkdownImageSource | null {
  if (!rel) return null
  if (isReplyImagePath(rel)) return { kind: 'local', relativePath: rel }
  const media = replyMediaKind(rel)
  return media ? { kind: 'local-media', relativePath: rel, media } : null
}

// Decide how a Markdown image's src should be handled when rendering inside an Agent or task node reply:
// - http(s): / data: and other non-file URI schemes stay on task #10's normal path (urlTransform blocks javascript: etc.).
// - file://, absolute paths, and relative paths resolve only to image, video, or audio files inside the Agent's folder (absolute
//   paths also inside its further folders, others); video and audio become players; outside paths or other extensions become
//   'blocked' so the browser never makes a request for them.
export function classifyMarkdownImageSource(rawSrc: string, roots: readonly string[], others: readonly string[] = []): MarkdownImageSource {
  const src = rawSrc.trim()
  if (!src) return { kind: 'external' }
  if (/^(?:https?:|data:)/i.test(src)) return { kind: 'external' }
  if (/^file:\/\//i.test(src)) {
    return embeddable(resolveAbsoluteInsideRoots(src, roots, others)) ?? { kind: 'blocked' }
  }
  const windowsAbs = /^[a-zA-Z]:[/\\]/.test(src)
  if (!windowsAbs && /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(src)) return { kind: 'external' }

  const decoded = decodePercent(src)
  if (src.startsWith('/') || windowsAbs) {
    return (
      embeddable(resolveAbsoluteInsideRoots(decoded, roots, others)) ??
      embeddable(resolveAbsoluteInsideRoots(src, roots, others)) ??
      { kind: 'blocked' }
    )
  }

  return embeddable(normalizeRelativePath(decoded)) ?? embeddable(normalizeRelativePath(src)) ?? { kind: 'blocked' }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function rootPattern(root: string): string | null {
  const norm = normalizeAbsoluteForMatch(root)
  if (!norm) return null
  const body = escapeRegExp(norm.normalized).replace(/\//g, '[/\\\\]').replace(/ /g, '(?: |%20)')
  if (/^[a-zA-Z]:/.test(norm.normalized)) {
    const drive = norm.normalized[0]!
    const driveClass = `[${drive.toLowerCase()}${drive.toUpperCase()}]`
    return `(?:file://(?:localhost)?/)?${driveClass}${body.slice(1)}`
  }
  return `(?:file://(?:localhost)?)?${body}`
}

export type BareTextPart =
  | { kind: 'text'; value: string }
  | { kind: 'image'; raw: string; relativePath: string }

// Full-width / CJK punctuation that terminates a bare path (matches remark-http-links.ts):
// comma, period, semicolon, colon, exclamation, question, ideographic comma, brackets, quotes.
export const CJK_PUNCT = '\\uFF0C\\u3002\\uFF1B\\uFF1A\\uFF01\\uFF1F\\u3001\\uFF08\\uFF09\\u3010\\u3011\\u300A\\u300B\\u201C\\u201D\\u2018\\u2019'

// Split a plain text node around bare absolute paths (or bare file:// paths) that point to supported image files inside roots.
// Matching by the known folder roots supports spaces in the root directory itself (e.g. "Application Support/Loop Now") while
// rejecting paths that sit outside the folder or continue into another extension (e.g. .png.bak).
export function splitBareLocalImagePaths(text: string, roots: readonly string[], others: readonly string[] = []): BareTextPart[] {
  if (!text || (roots.length === 0 && others.length === 0)) return [{ kind: 'text', value: text }]
  const patterns = [...new Set(
    [...roots, ...others]
      .sort((a, b) => b.length - a.length)
      .map(rootPattern)
      .filter((pattern): pattern is string => pattern !== null),
  )]
  if (patterns.length === 0) return [{ kind: 'text', value: text }]

  const regex = new RegExp(
    `(?:${patterns.join('|')})[/\\\\][^\\s"'\`<>()[\\]{}${CJK_PUNCT}]+?\\.(?:png|jpe?g|gif|webp|svg)(?=$|[\\s,;!?\\)\\]}'"\`<>${CJK_PUNCT}]|\\.(?![A-Za-z0-9_/-])|:(?![A-Za-z0-9_/-]))`,
    'gi',
  )

  const parts: BareTextPart[] = []
  let last = 0
  for (const match of text.matchAll(regex)) {
    const start = match.index
    const raw = match[0]!
    if (start > 0 && /[A-Za-z0-9_./\\-]/.test(text[start - 1]!)) continue
    const relativePath = resolveAbsoluteLocalImage(raw, roots, others)
    if (!relativePath) continue
    if (start > last) parts.push({ kind: 'text', value: text.slice(last, start) })
    parts.push({ kind: 'image', raw, relativePath })
    last = start + raw.length
  }
  if (parts.length === 0) return [{ kind: 'text', value: text }]
  if (last < text.length) parts.push({ kind: 'text', value: text.slice(last) })
  return parts
}

// Fetch image bytes through the folder content endpoint, enforcing maxBytes before buffering large files, and wrap them in a Blob URL
// with the image's MIME type (so SVG renders in <img> even though the folder endpoint sends application/octet-stream).
export async function loadLocalFolderImage(
  url: string,
  relativePath: string,
  maxBytes: number,
  signal?: AbortSignal,
  cache?: RequestCache,
): Promise<{ url: string; revoke: () => void } | null> {
  const mime = mimeTypeForImagePath(relativePath)
  if (!mime) return null
  let response: Response
  try {
    response = await fetch(url, { signal, cache })
  } catch {
    return null
  }
  if (!response.ok) return null

  const headerLength = response.headers.get('content-length')
  if (headerLength !== null) {
    const size = Number(headerLength)
    if (Number.isFinite(size) && size > maxBytes) {
      void response.body?.cancel().catch(() => {})
      return null
    }
  }

  let blob: Blob
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader()
    const chunks: Uint8Array<ArrayBuffer>[] = []
    let total = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value) continue
        total += value.byteLength
        if (total > maxBytes) {
          void reader.cancel().catch(() => {})
          return null
        }
        chunks.push(new Uint8Array(value))
      }
    } catch {
      return null
    }
    if (total === 0) return null
    blob = new Blob(chunks, { type: mime })
  } else {
    let buffer: ArrayBuffer
    try {
      buffer = await response.arrayBuffer()
    } catch {
      return null
    }
    if (buffer.byteLength === 0 || buffer.byteLength > maxBytes) return null
    blob = new Blob([buffer], { type: mime })
  }

  if (signal?.aborted) return null
  try {
    const result = await blobToImageUrl(blob)
    if (signal?.aborted) {
      result.revoke()
      return null
    }
    return result
  } catch {
    return null
  }
}

export function useLocalFolderImage(folder: ReplyFolderContext | undefined, relativePath: string) {
  const contentURL = folder ? folder.contentURL(relativePath) : null
  const maxBytes = folder?.maxBytes ?? DEFAULT_IMAGE_PREVIEW_MAX_BYTES
  const key = contentURL ? `${contentURL}\0${relativePath}\0${maxBytes}` : ''
  // Not part of the key: the picture of the last revision stays until the new one is there.
  const revision = folder?.document?.revision
  const [state, setState] = useState<{ key: string; status: 'ready' | 'error'; src: string | null } | null>(null)

  useEffect(() => {
    if (!contentURL || !key) return
    const controller = new AbortController()
    let revoke: (() => void) | null = null
    void loadLocalFolderImage(contentURL, relativePath, maxBytes, controller.signal, revision === undefined ? undefined : 'no-cache').then((loaded) => {
      if (controller.signal.aborted) {
        loaded?.revoke()
        return
      }
      if (!loaded) {
        setState({ key, status: 'error', src: null })
        return
      }
      revoke = loaded.revoke
      setState({ key, status: 'ready', src: loaded.url })
    })
    return () => {
      controller.abort()
      revoke?.()
    }
  }, [contentURL, relativePath, maxBytes, key, revision])

  if (!key) return { status: 'error' as const, src: null, contentURL: null }
  if (state?.key !== key) return { status: 'loading' as const, src: null, contentURL }
  return { status: state.status, src: state.src, contentURL }
}

export interface LoadedLocalImage {
  relativePath: string
  src: string
  contentURL: string
  alt: string
}

export function useLocalFolderImages(folder: ReplyFolderContext | undefined, paths: readonly string[]): LoadedLocalImage[] {
  const maxBytes = folder?.maxBytes ?? DEFAULT_IMAGE_PREVIEW_MAX_BYTES
  const entries = folder ? paths.map((relativePath) => ({ relativePath, contentURL: folder.contentURL(relativePath) })) : []
  const batchKey = entries.map((entry) => `${entry.relativePath}\0${entry.contentURL}`).join('\n') + `\n#${maxBytes}`
  const [loaded, setLoaded] = useState<{ batchKey: string; urls: Record<string, string> }>({ batchKey: '', urls: {} })

  useEffect(() => {
    if (!folder || paths.length === 0) return
    const controller = new AbortController()
    const revokers: (() => void)[] = []
    for (const relativePath of paths) {
      const contentURL = folder.contentURL(relativePath)
      void loadLocalFolderImage(contentURL, relativePath, maxBytes, controller.signal).then((result) => {
        if (controller.signal.aborted) {
          result?.revoke()
          return
        }
        if (!result) return
        revokers.push(result.revoke)
        setLoaded((prev) => ({
          batchKey,
          urls: prev.batchKey === batchKey ? { ...prev.urls, [relativePath]: result.url } : { [relativePath]: result.url },
        }))
      })
    }
    return () => {
      controller.abort()
      for (const revoke of revokers) revoke()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batchKey])

  if (loaded.batchKey !== batchKey) return []
  return entries.flatMap((entry) => {
    const src = loaded.urls[entry.relativePath]
    return src ? [{ ...entry, src, alt: nameOf(entry.relativePath) }] : []
  })
}
