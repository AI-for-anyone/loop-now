import { useEffect, useState } from 'react'
import { extensionOf, nameOf } from '@/features/folders/folder-source'
import {
  CJK_PUNCT,
  decodePercent,
  isAbsoluteReplyPath,
  normalizeRelativeOrRoot,
  replyPathTarget,
  resolveAbsoluteOrRoot,
  rootPattern,
  stripFileUrl,
  type ReplyFolderContext,
  type ReplyFolderTarget,
} from './local-images'

// Common file extensions used to recognize relative file paths in inline code and bare text without matching domain names
// (example.com) or version numbers (v0.3.5).
const KNOWN_FILE_EXTENSIONS = new Set([
  'html', 'htm', 'css', 'scss', 'sass', 'less',
  'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx',
  'json', 'jsonc', 'jsonl', 'map',
  'md', 'markdown', 'mdx', 'txt', 'csv', 'tsv', 'log', 'xml',
  'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'env', 'properties',
  'svg', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'ico', 'bmp',
  'woff', 'woff2', 'ttf', 'otf',
  'mp4', 'webm', 'm4v', 'mov', 'ogv', 'mp3', 'wav', 'ogg', 'oga', 'm4a', 'aac', 'flac', 'opus',
  'pdf', 'wasm', 'zip', 'gz', 'tgz', 'tar', 'bz2', 'xz', '7z', 'rar', 'zst',
  'go', 'py', 'rs', 'rb', 'java', 'kt', 'swift', 'c', 'h', 'cc', 'cpp', 'hpp', 'cs', 'php',
  'sh', 'bash', 'zsh', 'ps1', 'bat', 'sql', 'graphql', 'gql', 'proto', 'diff', 'patch', 'lock',
  'tex', 'rtf', 'doc', 'docx', 'odt', 'pages', 'xls', 'xlsx', 'ods', 'numbers', 'ppt', 'pptx', 'key',
])

const KNOWN_FILE_EXT_PATTERN = [...KNOWN_FILE_EXTENSIONS].join('|')

// Top-level POSIX directories used to recognize outside filesystem paths in inline code and bare text without mistaking slash
// commands (/model, /compact) or console/API routes (/api/..., /p/...) for local paths.
const OUTSIDE_POSIX_ROOTS = new Set([
  'etc', 'tmp', 'var', 'usr', 'bin', 'sbin', 'home', 'Users', 'private', 'opt',
  'Library', 'Applications', 'Volumes', 'System', 'mnt', 'media', 'srv', 'root',
  'proc', 'sys', 'dev', 'work', 'workspace',
])

const OUTSIDE_POSIX_ROOT_PATTERN = [...OUTSIDE_POSIX_ROOTS].join('|')

export type LocalLinkTarget =
  | { kind: 'external' }
  | { kind: 'local'; relativePath: string; trailingSlash: boolean; suffix: string }
  | { kind: 'local-dir'; relativePath: string }
  | { kind: 'outside' }
  | { kind: 'pending-root' }

export type InlineCodePath =
  | { kind: 'none' }
  | { kind: 'local'; relativePath: string; trailingSlash: boolean; certain: boolean }
  | { kind: 'local-dir'; relativePath: string }
  | { kind: 'outside' }
  | { kind: 'pending-root' }

export type BareLocalPart =
  | { kind: 'text'; value: string }
  | {
      kind: 'local'
      raw: string
      relativePath: string
      trailingSlash: boolean
      suffix: string
      certain: boolean
      // A bare name that starts with CJK letters and goes on in ASCII (Chinese prose glued to pelican.html, or a Chinese-led name
      // such as two ideographs then Roadmap.md) may be prose followed by a name: the name from its first ASCII letter, used only
      // when the whole one is not a file (see ShorterName).
      shorter?: ShorterName
    }
  | { kind: 'local-dir'; raw: string; relativePath: string }
  | { kind: 'outside'; raw: string }
  | { kind: 'pending-root'; raw: string }

// The shorter reading of a bare name: lead is the CJK letters in front, relativePath the rest.
export interface ShorterName {
  lead: string
  relativePath: string
}

function splitPathAndSuffix(value: string): { pathPart: string; suffix: string } {
  const q = value.indexOf('?')
  const h = value.indexOf('#')
  const cut = q >= 0 && h >= 0 ? Math.min(q, h) : q >= 0 ? q : h
  if (cut < 0) return { pathPart: value, suffix: '' }
  return { pathPart: value.slice(0, cut), suffix: value.slice(cut) }
}

// An address written in a document (ReplyFolderContext.document) as the same one written in a reply, where a relative path starts at the
// folder's root: the document's directory goes in front of it. A path that leads above the own folder becomes absolute, since it may lie
// in one of the further folders. Anything but a relative path stays as it is.
export function documentAddress(raw: string, folder: ReplyFolderContext): string {
  const address = raw.trim()
  if (!folder.document || !address || /^(?:[/\\#?]|[a-zA-Z][a-zA-Z0-9+.-]*:)/.test(address)) return raw
  const { directory } = folder.document
  // The address is percent-encoded, a directory is not.
  const encode = (path: string) => path.split('/').map((part) => (/^[a-zA-Z]:$/.test(part) ? part : encodeURIComponent(part))).join('/')
  const joined = directory ? `${encode(directory)}/${address}` : address
  const root = folder.roots[0]
  if (isAbsoluteReplyPath(directory) || root === undefined || normalizeRelativeOrRoot(splitPathAndSuffix(joined).pathPart) !== null) return joined
  return `${encode(root.replace(/\\/g, '/').replace(/\/+$/, ''))}/${joined}`
}

function hasKnownFileExtension(path: string): boolean {
  const ext = extensionOf(nameOf(path))
  return ext !== '' && KNOWN_FILE_EXTENSIONS.has(ext)
}

function looksLikeOutsidePosixPath(value: string): boolean {
  if (!value.startsWith('/') || value.startsWith('//')) return false
  if (/[\r\n"'`<>|*?{}();=,:]/.test(value)) return false
  const trimmed = value.replace(/\/+$/, '')
  const segments = trimmed.split('/').filter(Boolean)
  if (segments.length < 2) return false
  const first = segments[0]!
  if (first === 'api' || first === 'p' || first === 'agent') return false
  if (OUTSIDE_POSIX_ROOTS.has(first)) {
    // Allow spaces only under OS user/app directories that commonly contain spaces (e.g. Application Support).
    if (/\s/.test(value) && !['Users', 'Library', 'Applications', 'Volumes', 'home', 'mnt', 'media'].includes(first)) {
      return false
    }
    return true
  }
  if (/\s/.test(value)) return false
  return hasKnownFileExtension(trimmed)
}

// Classify a Markdown link's href inside an Agent or task node reply:
// - http(s), mailto, in-page anchors (#...), and other non-file URI schemes stay on Markdown's normal link path
//   (react-markdown's urlTransform still blocks dangerous schemes such as javascript:).
// - file://, POSIX/Windows absolute paths, and relative paths are resolved against the folder roots (absolute paths also against the
//   further folders' roots, others, as absolute reply paths); paths inside become 'local' (or 'local-dir' for the folder root
//   itself), while paths outside or escaping via '..' become 'outside' so they never navigate the console. While the roots are not
//   all known (rootsReady false), an absolute path in none of them is 'pending-root'.
export function classifyMarkdownLinkHref(
  rawHref: string,
  roots: readonly string[],
  rootsReady = true,
  others: readonly string[] = [],
): LocalLinkTarget {
  const href = rawHref.trim()
  if (!href || href.startsWith('#')) return { kind: 'external' }
  if (/^(?:https?:\/\/|mailto:)/i.test(href)) return { kind: 'external' }

  if (/^file:\/\//i.test(href)) {
    const { pathPart, suffix } = splitPathAndSuffix(href)
    const unwrapped = stripFileUrl(pathPart)
    if (!unwrapped) return rootsReady ? { kind: 'outside' } : { kind: 'pending-root' }
    const trailingSlash = /[/\\]$/.test(unwrapped)
    const resolved = resolveAbsoluteOrRoot(unwrapped, roots, others)
    if (resolved === 'root') return { kind: 'local-dir', relativePath: '' }
    if (resolved) return { kind: 'local', relativePath: resolved, trailingSlash, suffix }
    return rootsReady ? { kind: 'outside' } : { kind: 'pending-root' }
  }

  const windowsAbs = /^[a-zA-Z]:[/\\]/.test(href)
  if (!windowsAbs && /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(href)) return { kind: 'external' }

  const { pathPart, suffix } = splitPathAndSuffix(href)
  const decoded = decodePercent(pathPart)
  const trailingSlash = /[/\\]$/.test(pathPart)

  if (href.startsWith('/') || windowsAbs) {
    const resolved = resolveAbsoluteOrRoot(decoded, roots, others) ?? resolveAbsoluteOrRoot(pathPart, roots, others)
    if (resolved === 'root') return { kind: 'local-dir', relativePath: '' }
    if (resolved) return { kind: 'local', relativePath: resolved, trailingSlash, suffix }
    return rootsReady ? { kind: 'outside' } : { kind: 'pending-root' }
  }

  const rel = normalizeRelativeOrRoot(decoded) ?? normalizeRelativeOrRoot(pathPart)
  if (rel === 'root') return { kind: 'local-dir', relativePath: '' }
  if (rel) return { kind: 'local', relativePath: rel, trailingSlash, suffix }
  return { kind: 'outside' }
}

// Classify an inline-code token (`...`) inside a reply:
// - Absolute paths and file:// URLs inside roots are certain local paths (missing shows a tooltip).
// - Explicit relative paths starting with './' are certain local paths.
// - Other plausible relative paths (nested paths or known file extensions) are uncertain local candidates: they become clickable
//   links only when the file/directory actually exists, and stay untouched plain code on 404.
// - Outside absolute paths, file:// URLs, Windows paths, and '../' escapes become 'outside' ('pending-root' while the roots are not
//   all known). Absolute paths inside the further folders (others) are certain local reply paths.
export function classifyInlineCodePath(
  rawCode: string,
  roots: readonly string[],
  rootsReady = true,
  others: readonly string[] = [],
): InlineCodePath {
  const text = rawCode.trim()
  if (!text || /[\r\n]/.test(text)) return { kind: 'none' }

  if (/^file:\/\//i.test(text)) {
    const { pathPart } = splitPathAndSuffix(text)
    const unwrapped = stripFileUrl(pathPart)
    if (!unwrapped) return rootsReady ? { kind: 'outside' } : { kind: 'pending-root' }
    const trailingSlash = /[/\\]$/.test(unwrapped)
    const resolved = resolveAbsoluteOrRoot(unwrapped, roots, others)
    if (resolved === 'root') return { kind: 'local-dir', relativePath: '' }
    if (resolved) return { kind: 'local', relativePath: resolved, trailingSlash, certain: true }
    return rootsReady ? { kind: 'outside' } : { kind: 'pending-root' }
  }

  const windowsAbs = /^[a-zA-Z]:[/\\]/.test(text)
  if (!windowsAbs && /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(text)) return { kind: 'none' }

  if (windowsAbs) {
    if (/["'`<>|*?]/.test(text)) return { kind: 'none' }
    const trailingSlash = /[/\\]$/.test(text)
    const resolved = resolveAbsoluteOrRoot(text, roots, others)
    if (resolved === 'root') return { kind: 'local-dir', relativePath: '' }
    if (resolved) return { kind: 'local', relativePath: resolved, trailingSlash, certain: true }
    return rootsReady ? { kind: 'outside' } : { kind: 'pending-root' }
  }

  if (text.startsWith('/')) {
    const trailingSlash = /\/$/.test(text)
    const resolved = resolveAbsoluteOrRoot(text, roots, others)
    if (resolved === 'root') return { kind: 'local-dir', relativePath: '' }
    if (resolved) return { kind: 'local', relativePath: resolved, trailingSlash, certain: true }
    if (!looksLikeOutsidePosixPath(text)) return { kind: 'none' }
    return rootsReady ? { kind: 'outside' } : { kind: 'pending-root' }
  }

  if (/^(?:\.\.[/\\])+/.test(text)) {
    if (/[\s"'`<>|*?{}();=,:]/.test(text)) return { kind: 'none' }
    const rel = normalizeRelativeOrRoot(text)
    return rel === null ? { kind: 'outside' } : { kind: 'none' }
  }

  if (/["'`<>|*?{}();=,:#@]/.test(text) || /^[~$!-]/.test(text)) return { kind: 'none' }

  const trailingSlash = /[/\\]$/.test(text)
  if (/^\.[/\\]/.test(text)) {
    if (/\s/.test(text) && !hasKnownFileExtension(text)) return { kind: 'none' }
    const rel = normalizeRelativeOrRoot(text)
    if (rel === 'root') return { kind: 'local-dir', relativePath: '' }
    if (rel) return { kind: 'local', relativePath: rel, trailingSlash, certain: true }
    return { kind: 'outside' }
  }

  if (/\s/.test(text) || text.startsWith('.')) return { kind: 'none' }
  const hasSlash = text.includes('/') || text.includes('\\')
  if (!hasSlash && !hasKnownFileExtension(text)) return { kind: 'none' }
  // Skip short all-caps word pairs like GET/POST or ON/OFF.
  if (hasSlash && !trailingSlash && !hasKnownFileExtension(text) && /^[A-Z0-9_-]+\/[A-Z0-9_-]+$/.test(text)) {
    return { kind: 'none' }
  }
  const rel = normalizeRelativeOrRoot(text)
  if (rel === 'root') return { kind: 'local-dir', relativePath: '' }
  if (rel) return { kind: 'local', relativePath: rel, trailingSlash, certain: false }
  return text.includes('..') ? { kind: 'outside' } : { kind: 'none' }
}

const TRAILING_PUNCT = /[.,;!?]+$/

// Chinese, Japanese and Korean letters (kana, CJK ideographs, Hangul). They may be anywhere in a bare relative file name, not at the
// start of a folder name in front of it: Chinese prose has no spaces, so the run of letters before a name is looked at in two ways
// (see ShorterName), and prose before a path (folder/name) is never taken for a folder.
const CJK_LETTERS = '\\u3040-\\u30FF\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uF900-\\uFAFF\\uAC00-\\uD7AF'
const CJK_LETTER = new RegExp(`[${CJK_LETTERS}]`)
const CJK_LEAD = new RegExp(`^[${CJK_LETTERS}]+(?=[A-Za-z0-9])`)
const NAME_CHAR = new RegExp(`[A-Za-z0-9._~+${CJK_LETTERS}-]`)
const FOLDER_SEGMENT = `[A-Za-z0-9._~+-][A-Za-z0-9._~+${CJK_LETTERS}-]*`
const NAME_SEGMENT = `[A-Za-z0-9._~+${CJK_LETTERS}-]+`

// Where a bare relative name found at start really starts: a name that begins with a separator (-, _, ., ~, +) right after CJK
// letters continues to the left (two ideographs, then -v2.md), over those letters and the ASCII name characters, not before from.
function bareNameStart(text: string, start: number, from: number): number {
  if (start <= from || /^[A-Za-z0-9]/.test(text[start]!) || !CJK_LETTER.test(text[start - 1]!)) return start
  let at = start
  while (at > from && NAME_CHAR.test(text[at - 1]!)) at--
  return at
}

function trimBareRaw(raw: string): string {
  let trimmed = raw.replace(TRAILING_PUNCT, '')
  if (trimmed.endsWith(':') && !/^[a-zA-Z]:$/.test(trimmed)) trimmed = trimmed.slice(0, -1)
  return trimmed
}

// Split a plain text node around bare local paths (inside roots, outside absolute/file:///../ paths, and ASCII relative file paths
// with known extensions). Matching known roots first preserves spaces in the root directory itself (e.g. Application Support).
export function splitBareLocalPaths(
  text: string,
  roots: readonly string[],
  rootsReady = true,
  others: readonly string[] = [],
): BareLocalPart[] {
  if (!text) return [{ kind: 'text', value: text }]

  const rootPatterns = [...new Set(
    [...roots, ...others]
      .sort((a, b) => b.length - a.length)
      .map(rootPattern)
      .filter((pattern): pattern is string => pattern !== null),
  )]

  const branches: string[] = []
  if (rootPatterns.length > 0) {
    branches.push(
      `(?:${rootPatterns.join('|')})(?:[/\\\\][^\\s"'\`<>()[\\]{}${CJK_PUNCT}]*|(?=$|[\\s,;!?\\)\\]}'"\`<>:${CJK_PUNCT}]|\\.(?![A-Za-z0-9_/-])))`,
    )
  }
  // Bare file:// URLs, Windows absolute paths, POSIX outside paths, relative ../ escapes, and ASCII relative file paths.
  branches.push(`file://(?:localhost)?/[^\\s"'\`<>()[\\]{}${CJK_PUNCT}]+`)
  branches.push(`[A-Za-z]:[/\\\\][^\\s"'\`<>()[\\]{}${CJK_PUNCT}]+`)
  branches.push(`/(?:${OUTSIDE_POSIX_ROOT_PATTERN})/[^\\s"'\`<>()[\\]{}${CJK_PUNCT}]+`)
  branches.push(`(?:\\.\\.[/\\\\])+[A-Za-z0-9._~+/-]+`)
  branches.push(`(?:\\./)?(?:${FOLDER_SEGMENT}/)*${NAME_SEGMENT}\\.(?:${KNOWN_FILE_EXT_PATTERN})(?=$|[\\s,;!?\\)\\]}'"\`<>:${CJK_PUNCT}]|\\.(?![A-Za-z0-9_/-]))`)

  const regex = new RegExp(branches.join('|'), 'gi')
  const parts: BareLocalPart[] = []
  let last = 0

  for (const match of text.matchAll(regex)) {
    let start = match.index
    let raw = trimBareRaw(match[0]!)
    if (!raw) continue
    if (!/^(?:file:\/\/|[/\\]|[A-Za-z]:|\.\.?[/\\])/i.test(raw)) {
      const from = bareNameStart(text, start, last)
      raw = text.slice(from, start) + raw
      start = from
    }

    // Check left boundary: do not match inside a longer word, email, URL, or path prefix.
    if (start > 0) {
      const prev = text[start - 1]!
      if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw) || raw.startsWith('../') || raw.startsWith('..\\')) {
        if (/[A-Za-z0-9_./\\:-]/.test(prev)) continue
      } else if (/^file:\/\//i.test(raw)) {
        if (/[A-Za-z0-9_./\\-]/.test(prev)) continue
      } else if (/[A-Za-z0-9_./\\:@-]/.test(prev)) {
        continue
      }
    }

    let part: BareLocalPart | null = null
    if (/^file:\/\//i.test(raw) || raw.startsWith('/') || /^[A-Za-z]:[/\\]/.test(raw)) {
      const { pathPart, suffix } = /^file:\/\//i.test(raw) ? splitPathAndSuffix(raw) : { pathPart: raw, suffix: '' }
      const unwrapped = /^file:\/\//i.test(raw) ? stripFileUrl(pathPart) : pathPart
      if (!unwrapped) {
        part = { kind: 'outside', raw }
      } else {
        const trailingSlash = /[/\\]$/.test(unwrapped)
        const resolved = resolveAbsoluteOrRoot(unwrapped, roots, others)
        if (resolved === 'root') {
          part = { kind: 'local-dir', raw, relativePath: '' }
        } else if (resolved) {
          part = { kind: 'local', raw, relativePath: resolved, trailingSlash, suffix, certain: true }
        } else if (!rootsReady) {
          part = { kind: 'pending-root', raw }
        } else {
          part = { kind: 'outside', raw }
        }
      }
    } else if (/^(?:\.\.[/\\])+/.test(raw)) {
      if (normalizeRelativeOrRoot(raw) === null) part = { kind: 'outside', raw }
    } else {
      const rel = normalizeRelativeOrRoot(raw)
      if (rel && rel !== 'root') {
        part = { kind: 'local', raw, relativePath: rel, trailingSlash: false, suffix: '', certain: raw.startsWith('./') }
        const lead = CJK_LEAD.exec(raw)?.[0]
        const shorter = lead ? normalizeRelativeOrRoot(raw.slice(lead.length)) : null
        if (lead && shorter && shorter !== 'root') part.shorter = { lead, relativePath: shorter }
      }
    }

    if (!part) continue
    if (start > last) parts.push({ kind: 'text', value: text.slice(last, start) })
    parts.push(part)
    last = start + raw.length
  }

  if (parts.length === 0) return [{ kind: 'text', value: text }]
  if (last < text.length) parts.push({ kind: 'text', value: text.slice(last) })
  return parts
}

// at: the reply path where a bare relative name was found, when that is in another of the reply's folders (an absolute path, see
// ReplyFolderContext.others); open the entry by it.
export type LocalEntryStatus =
  | { kind: 'file'; size?: number; at?: string }
  | { kind: 'dir'; at?: string }
  | { kind: 'missing' }
  | { kind: 'too-large'; at?: string }
  | { kind: 'outside' }
  | { kind: 'unavailable' }

// Whether a path in a reply names its place itself (an absolute path or a file:// URL), so it belongs to the folder it resolves to
// and is never looked for elsewhere.
export function isAnchoredPath(raw: string): boolean {
  const text = raw.trim()
  return /^file:\/\//i.test(text) || text.startsWith('/') || /^[a-zA-Z]:[/\\]/.test(text)
}

// Probe whether a reply path exists as a readable file, a directory, is missing, is over the preview limit, or escapes its folder
// via a symlink, in the folder it belongs to. A relative path the reply's own folder does not have is looked for in the further
// folders that take bare names too, those marked 'before' first: the first that has it wins, and its status says where (at). An
// anchored path (written as the own folder's absolute path or file:// URL, see isAnchoredPath) is asked of the own folder only.
export async function probeLocalFolderEntry(
  folder: ReplyFolderContext,
  relativePath: string,
  trailingSlash: boolean,
  signal?: AbortSignal,
  anchored = false,
): Promise<LocalEntryStatus> {
  if (isAbsoluteReplyPath(relativePath)) {
    const target = replyPathTarget(folder, relativePath)
    return target ? probeFolderEntry(target.folder, target.path, trailingSlash, signal) : { kind: 'outside' }
  }
  if (anchored) return probeFolderEntry(folder, relativePath, trailingSlash, signal)
  const named = (where: 'before' | 'after') => (folder.others ?? []).filter((other) => other.relativeNames === where)
  let own: LocalEntryStatus | null = null
  for (const candidate of [...named('before'), null, ...named('after')]) {
    if (candidate === null) {
      own = await probeFolderEntry(folder, relativePath, trailingSlash, signal)
      if (own.kind !== 'missing') return own
      continue
    }
    const found = await probeFolderEntry(candidate, relativePath, trailingSlash, signal)
    if (found.kind === 'file' || found.kind === 'dir' || found.kind === 'too-large') {
      const root = candidate.roots[0]!
      const at = relativePath === '' ? root : `${root.replace(/[/\\]+$/, '').replace(/\\/g, '/')}/${relativePath}`
      return { ...found, at }
    }
  }
  return own ?? { kind: 'missing' }
}

// Probe one folder by a path relative to it. Uses HEAD on the raw endpoint (no file bytes transferred) and falls back to
// checkDirectory on 422.
async function probeFolderEntry(
  folder: ReplyFolderTarget,
  relativePath: string,
  trailingSlash: boolean,
  signal?: AbortSignal,
): Promise<LocalEntryStatus> {
  if (relativePath === '') return { kind: 'dir' }

  if (trailingSlash && folder.checkDirectory) {
    const dirState = await folder.checkDirectory(relativePath, signal)
    if (dirState === 'dir') return { kind: 'dir' }
    if (dirState === 'missing') return { kind: 'missing' }
    return { kind: 'unavailable' }
  }

  if (!folder.rawURL) return { kind: 'unavailable' }

  let response: Response
  try {
    response = await fetch(folder.rawURL(relativePath), { method: 'HEAD', signal })
  } catch {
    return { kind: 'unavailable' }
  }

  if (response.ok) {
    const rawLength = response.headers.get('content-length')
    const parsed = rawLength !== null && rawLength.trim() !== '' ? Number(rawLength) : NaN
    return Number.isFinite(parsed) && parsed >= 0 ? { kind: 'file', size: parsed } : { kind: 'file' }
  }
  if (response.status === 404) return { kind: 'missing' }
  if (response.status === 413) return { kind: 'too-large' }
  if (response.status === 422) {
    if (folder.checkDirectory) {
      const dirState = await folder.checkDirectory(relativePath, signal)
      if (dirState === 'dir') return { kind: 'dir' }
      if (dirState === 'missing') return { kind: 'missing' }
      return { kind: 'outside' }
    }
    return trailingSlash ? { kind: 'dir' } : { kind: 'outside' }
  }
  return { kind: 'unavailable' }
}

// Per-Markdown probe cache: deduplicates repeated paths inside one reply and aborts in-flight checks when the reply unmounts.
export interface LocalProbeStore {
  probe: (folder: ReplyFolderContext, relativePath: string, trailingSlash: boolean, anchored?: boolean) => Promise<LocalEntryStatus>
  peek: (key: string) => LocalEntryStatus | undefined
  keyOf: (folder: ReplyFolderContext, relativePath: string, trailingSlash: boolean, anchored?: boolean) => string
  activate: () => void
  abort: () => void
}

export function createLocalProbeStore(): LocalProbeStore {
  let controller = new AbortController()
  const inflight = new Map<string, Promise<LocalEntryStatus>>()
  const settled = new Map<string, LocalEntryStatus>()

  const keyOf = (folder: ReplyFolderContext, relativePath: string, trailingSlash: boolean, anchored = false) =>
    `${probeKey(folder, relativePath, trailingSlash, anchored)}\0${folder.checkDirectory ? '1' : '0'}`

  return {
    keyOf,
    peek: (key) => settled.get(key),
    probe: (folder, relativePath, trailingSlash, anchored = false) => {
      const key = keyOf(folder, relativePath, trailingSlash, anchored)
      const done = settled.get(key)
      if (done) return Promise.resolve(done)
      const pending = inflight.get(key)
      if (pending) return pending
      const active = controller
      const run = probeLocalFolderEntry(folder, relativePath, trailingSlash, active.signal, anchored).then((result) => {
        if (!active.signal.aborted) settled.set(key, result)
        if (inflight.get(key) === run) inflight.delete(key)
        return result
      })
      inflight.set(key, run)
      return run
    },
    activate: () => {
      if (controller.signal.aborted) controller = new AbortController()
    },
    abort: () => {
      controller.abort()
      inflight.clear()
    },
  }
}

// What a probe's answer depends on: the path's raw URL, the path, and, for a relative path that is not anchored, the further folders
// a bare name may also be found in (so an anchored and a bare mention of a path share one probe when there are none).
function probeKey(folder: ReplyFolderContext, relativePath: string, trailingSlash: boolean, anchored: boolean): string {
  const others = anchored || isAbsoluteReplyPath(relativePath)
    ? ''
    : (folder.others ?? []).filter((other) => other.relativeNames).map((other) => `${other.relativeNames}:${other.roots.join('|')}`).join(';')
  return `${folder.rawURL?.(relativePath) ?? ''}\0${relativePath}\0${trailingSlash ? '1' : '0'}\0${others}`
}

export function useLocalEntryStatus(
  folder: ReplyFolderContext | undefined,
  relativePath: string,
  trailingSlash: boolean,
  streaming: boolean,
  store: LocalProbeStore | null,
  anchored = false,
): 'loading' | LocalEntryStatus {
  // Probes wait until every folder of the reply is known, so a name found only in a further folder does not show missing first.
  const waiting = streaming || folder?.rootsReady === false
  const key = folder && !waiting
    ? (store ? store.keyOf(folder, relativePath, trailingSlash, anchored) : probeKey(folder, relativePath, trailingSlash, anchored))
    : ''
  const cached = key && store ? store.peek(key) : undefined
  const [state, setState] = useState<{ key: string; status: LocalEntryStatus } | null>(null)

  useEffect(() => {
    if (!folder || waiting || !key || cached) return
    let active = true
    const controller = store ? undefined : new AbortController()
    const run = store
      ? store.probe(folder, relativePath, trailingSlash, anchored)
      : probeLocalFolderEntry(folder, relativePath, trailingSlash, controller!.signal, anchored)
    void run.then((status) => {
      if (active) setState({ key, status })
    })
    return () => {
      active = false
      controller?.abort()
    }
  }, [folder, relativePath, trailingSlash, waiting, store, key, cached, anchored])

  if (!folder) return { kind: 'unavailable' }
  if (waiting) return 'loading'
  if (cached) return cached
  if (state?.key !== key) return 'loading'
  return state.status
}

// Probe a batch of reply paths through the shared reply ProbeStore, one status per entry in order; an anchored entry is asked of its
// own folder only (the same path may come twice, written both ways).
export function useLocalEntryStatuses(
  folder: ReplyFolderContext | undefined,
  entries: readonly { relativePath: string; anchored?: boolean }[],
  streaming: boolean,
  store: LocalProbeStore | null,
): ('loading' | LocalEntryStatus)[] {
  const waiting = streaming || folder?.rootsReady === false
  const keys = folder && !waiting
    ? entries.map(({ relativePath, anchored = false }) =>
        store ? store.keyOf(folder, relativePath, false, anchored) : probeKey(folder, relativePath, false, anchored),
      )
    : []
  const batchKey = keys.join('\n')
  const [state, setState] = useState<{ batchKey: string; results: Record<string, LocalEntryStatus> }>({ batchKey: '', results: {} })

  useEffect(() => {
    if (!folder || waiting || !batchKey) return
    let active = true
    const controller = store ? undefined : new AbortController()
    for (let i = 0; i < entries.length; i++) {
      const { relativePath, anchored = false } = entries[i]!
      const key = keys[i]!
      if (store?.peek(key)) continue
      const run = store
        ? store.probe(folder, relativePath, false, anchored)
        : probeLocalFolderEntry(folder, relativePath, false, controller!.signal, anchored)
      void run.then((status) => {
        if (!active) return
        setState((prev) => ({
          batchKey,
          results: prev.batchKey === batchKey ? { ...prev.results, [key]: status } : { [key]: status },
        }))
      })
    }
    return () => {
      active = false
      controller?.abort()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batchKey, folder, waiting, store])

  return entries.map((_, i) => {
    if (!folder) return { kind: 'unavailable' }
    if (waiting) return 'loading'
    const key = keys[i]!
    return store?.peek(key) ?? (state.batchKey === batchKey ? state.results[key] : undefined) ?? 'loading'
  })
}

// Whether a bare name's card gives way to the card of a mention that names the same file by its path (see FileCardCandidate): the
// name is in the own folder (or missing everywhere) and the reply names that own file by its path, or the name opens in a further
// folder at an absolute path the reply names.
export function cardGivesWay(
  folder: ReplyFolderContext,
  shadow: { shadowOwn?: boolean; shadowAt?: readonly string[] },
  status: LocalEntryStatus,
): boolean {
  const at = 'at' in status ? status.at : undefined
  if (at === undefined) return Boolean(shadow.shadowOwn)
  const target = replyPathTarget(folder, at)
  if (!target) return false
  return (shadow.shadowAt ?? []).some((path) => {
    const named = replyPathTarget(folder, path)
    return named !== null && named.other === target.other && named.path === target.path
  })
}
