import { nameOf } from '@/features/folders/folder-source'
import { classifyFencedPath } from './file-cards'
import {
  classifyInlineCodePath,
  classifyMarkdownLinkHref,
  documentAddress,
  isAnchoredPath,
  splitBareLocalPaths,
} from './local-files'
import {
  classifyMarkdownImageSource,
  isAbsoluteReplyPath,
  isReplyImagePath,
  otherRootsOf,
  resolveAbsoluteLocalImage,
  type ReplyFolderContext,
} from './local-images'

type HastNode = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: HastNode[] }

export interface FileCardCandidate {
  relativePath: string
  certain: boolean
  // Named by the own folder's absolute path or file:// URL: checked in the own folder only (see isAnchoredPath).
  anchored?: boolean
  // A bare name's card gives way to the card of a mention that names the same file by its path, so a file has one card. shadowOwn:
  // the reply names this name in the own folder by its path; shadowAt: absolute paths in further folders the reply names that end
  // in this name. Which one applies is known once the probe says where the name is (see cardGivesWay).
  shadowOwn?: boolean
  shadowAt?: string[]
  // The card of a bare name's shorter reading (see ShorterName), used when the whole name is not a file.
  shorter?: Omit<FileCardCandidate, 'shorter'>
}

// One mention of a file that may get a card: its reply path, and whether it was written as an absolute path or file:// URL;
// shorter: the shorter reading of a bare name (see ShorterName).
interface FileMention {
  relativePath: string
  anchored: boolean
  shorter?: string
}

const HEADINGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6'])
const LISTS = new Set(['ul', 'ol'])

const isElement = (node: HastNode, tag?: string) => node.type === 'element' && (tag ? node.tagName === tag : Boolean(node.tagName))

function textOf(node: HastNode): string {
  if (node.type === 'text') return node.value ?? ''
  return (node.children ?? []).map(textOf).join('')
}

function preLanguage(node: HastNode): string | null {
  const code = node.children?.find((child) => isElement(child, 'code'))
  const classes = code?.properties?.className
  const language = Array.isArray(classes) ? classes.map(String).find((name) => name.startsWith('language-')) : undefined
  return language ? language.slice('language-'.length) : null
}

function makeMarkerLink(properties: Record<string, unknown>, children: HastNode[]): HastNode {
  return {
    type: 'element',
    tagName: 'a',
    properties: { href: '', ...properties },
    children,
  }
}

function makeStrip(paths: string[], inline = false): HastNode {
  return {
    type: 'element',
    tagName: 'div',
    properties: {
      dataMdLocalStrip: JSON.stringify(paths),
      ...(inline ? { dataMdLocalStripInline: '' } : {}),
    },
    children: [],
  }
}

function makeFileCards(cards: FileCardCandidate[], inline = false): HastNode {
  return {
    type: 'element',
    tagName: 'div',
    properties: {
      dataMdFileCards: JSON.stringify(cards),
      ...(inline ? { dataMdFileCardsInline: '' } : {}),
    },
    children: [],
  }
}

function uniqueNew(paths: string[], exclude: ReadonlySet<string>): string[] {
  const seen = new Set(exclude)
  const out: string[] = []
  for (const path of paths) {
    if (seen.has(path)) continue
    seen.add(path)
    out.push(path)
  }
  return out
}

interface ReplyCardState {
  // Whether a bare name may open in another folder than the own one (a further folder takes bare names).
  fallback: boolean
  // Card keys (cardKey) referenced with certainty (explicit link, absolute/file:// path, or ./ path) anywhere in this reply.
  certainCards: ReadonlySet<string>
  // Files the reply names by their path anywhere: own-folder paths written as an absolute path or file:// URL, and absolute paths
  // in further folders.
  namedOwn: ReadonlySet<string>
  namedAbs: readonly string[]
  // Card keys of every file the reply names as a whole (in text, code or a link, certain or not): a bare name's shorter reading
  // that is also named on its own leaves the card to that mention.
  mentioned: ReadonlySet<string>
  // Card keys that have already claimed their single card slot in this reply.
  emittedCards: Set<string>
  // Video and audio files whose embed already became this reply's one player for them.
  placedMedia: Set<string>
}

const hasFallback = (folder: ReplyFolderContext) => (folder.others ?? []).some((other) => other.relativeNames)

// A card's identity. A bare (or ./) name may open in another folder than the own one, so when one can, it is kept apart from the
// same name written as the own folder's absolute path or file:// URL; an absolute path in a further folder is its own.
function cardKey(mention: FileMention, fallback: boolean): string {
  if (isAbsoluteReplyPath(mention.relativePath)) return `abs:${mention.relativePath}`
  return mention.anchored || !fallback ? `own:${mention.relativePath}` : `name:${mention.relativePath}`
}

function cardCandidate(mention: FileMention, state: ReplyCardState): FileCardCandidate {
  const key = cardKey(mention, state.fallback)
  const candidate: FileCardCandidate = { relativePath: mention.relativePath, certain: state.certainCards.has(key) }
  if (key.startsWith('own:') && state.namedOwn.has(mention.relativePath)) candidate.anchored = true
  if (key.startsWith('name:')) {
    if (state.namedOwn.has(mention.relativePath)) candidate.shadowOwn = true
    const at = state.namedAbs.filter((path) => path.endsWith(`/${mention.relativePath}`))
    if (at.length > 0) candidate.shadowAt = at
  }
  return candidate
}

function takeNewFileCards(mentions: FileMention[], state: ReplyCardState): FileCardCandidate[] {
  const out: FileCardCandidate[] = []
  for (const mention of mentions) {
    const key = cardKey(mention, state.fallback)
    if (state.emittedCards.has(key)) continue
    state.emittedCards.add(key)
    const candidate = cardCandidate(mention, state)
    // The shorter reading takes its card slot too, unless the reply names it on its own somewhere (that mention has the card).
    if (mention.shorter) {
      const shorter: FileMention = { relativePath: mention.shorter, anchored: false }
      const shorterKey = cardKey(shorter, state.fallback)
      if (!state.emittedCards.has(shorterKey) && !state.mentioned.has(shorterKey)) {
        state.emittedCards.add(shorterKey)
        candidate.shorter = cardCandidate(shorter, state)
      }
    }
    out.push(candidate)
  }
  return out
}

// Pre-pass: gather the card keys of all non-image local paths that appear with certainty anywhere in the reply, so reply-wide dedupe
// keeps certainty even when an earlier mention of the same file used a bare relative filename; the files named by their path
// (an absolute path or file:// URL), whose cards a bare name's card gives way to; and the card keys of every file named at all.
function collectCertainFilePaths(
  tree: HastNode,
  folder: ReplyFolderContext,
): { certain: Set<string>; namedOwn: Set<string>; namedAbs: string[]; mentioned: Set<string> } {
  const rootsReady = folder.rootsReady ?? true
  const others = otherRootsOf(folder)
  const fallback = hasFallback(folder)
  const certain = new Set<string>()
  const namedOwn = new Set<string>()
  const namedAbs = new Set<string>()
  const mentioned = new Set<string>()
  const mention = (relativePath: string, raw: string) => mentioned.add(cardKey({ relativePath, anchored: isAnchoredPath(raw) }, fallback))
  const add = (relativePath: string, raw: string) => {
    const anchored = isAnchoredPath(raw)
    mention(relativePath, raw)
    certain.add(cardKey({ relativePath, anchored }, fallback))
    if (isAbsoluteReplyPath(relativePath)) namedAbs.add(relativePath)
    else if (anchored) namedOwn.add(relativePath)
  }
  const walk = (node: HastNode, inLink: boolean) => {
    if (node.type === 'text') {
      if (inLink || !node.value) return
      for (const part of splitBareLocalPaths(node.value, folder.roots, rootsReady, others)) {
        if (part.kind === 'local' && !part.trailingSlash && !isReplyImagePath(part.relativePath)) {
          if (part.certain) add(part.relativePath, part.raw)
          else mention(part.relativePath, part.raw)
        }
      }
      return
    }
    if (!isElement(node)) {
      for (const child of node.children ?? []) walk(child, inLink)
      return
    }
    const tag = node.tagName ?? ''
    if (tag === 'pre') {
      const text = textOf(node)
      const classified = classifyFencedPath(text, folder.roots, rootsReady, preLanguage(node), others)
      if (classified.kind === 'file') {
        if (classified.certain) add(classified.relativePath, text)
        else mention(classified.relativePath, text)
      }
      return
    }
    if (tag === 'code') {
      if (!inLink) {
        const text = textOf(node)
        const classified = classifyInlineCodePath(text, folder.roots, rootsReady, others)
        if (classified.kind === 'local' && !classified.trailingSlash && !isReplyImagePath(classified.relativePath)) {
          if (classified.certain) add(classified.relativePath, text)
          else mention(classified.relativePath, text)
        }
      }
      return
    }
    if (tag === 'a') {
      const href = typeof node.properties?.href === 'string' ? node.properties.href : ''
      const classified = classifyMarkdownLinkHref(href, folder.roots, rootsReady, others)
      if (classified.kind === 'local' && !classified.trailingSlash && !isReplyImagePath(classified.relativePath)) {
        add(classified.relativePath, href)
      }
      for (const child of node.children ?? []) walk(child, true)
      return
    }
    for (const child of node.children ?? []) walk(child, inLink)
  }
  walk(tree, false)
  return { certain, namedOwn, namedAbs: [...namedAbs], mentioned }
}

// Pre-pass: the card keys of video and audio files embedded (![](clip.mp4)) anywhere in the reply outside links. Their player stands
// where the embed is, so a mention in text (before or after it) adds no player card of its own; an embed of the own folder covers the
// name written either way.
function collectEmbeddedMedia(tree: HastNode, folder: ReplyFolderContext): Set<string> {
  const others = otherRootsOf(folder)
  const fallback = hasFallback(folder)
  const embedded = new Set<string>()
  const walk = (node: HastNode, inLink: boolean) => {
    if (isElement(node, 'img')) {
      if (inLink) return
      const src = typeof node.properties?.src === 'string' ? node.properties.src : ''
      const classified = classifyMarkdownImageSource(src, folder.roots, others)
      if (classified.kind === 'local-media') {
        embedded.add(cardKey({ relativePath: classified.relativePath, anchored: true }, fallback))
        embedded.add(cardKey({ relativePath: classified.relativePath, anchored: false }, fallback))
      }
      return
    }
    if (isElement(node, 'pre')) return
    for (const child of node.children ?? []) walk(child, inLink || isElement(node, 'a'))
  }
  walk(tree, false)
  return embedded
}

function altOf(node: HastNode): string {
  return typeof node.properties?.alt === 'string' ? node.properties.alt : ''
}

function altText(alt: string): HastNode {
  return { type: 'element', tagName: 'span', properties: {}, children: [{ type: 'text', value: alt }] }
}

interface InlineCollection {
  // Local image paths named in inline code or bare text (candidates for trailing thumbnails).
  textPaths: string[]
  // Local image paths already rendered as Markdown <img> elements inside this block.
  markdownImagePaths: Set<string>
  // Local non-image file paths named via Markdown links, inline code, or bare text (candidates for file cards).
  filePaths: FileMention[]
  // The reply's media files that already have their player (shared across the reply).
  placedMedia: Set<string>
}

function newInlineCollection(state: ReplyCardState): InlineCollection {
  return { textPaths: [], markdownImagePaths: new Set(), filePaths: [], placedMedia: state.placedMedia }
}

// A Markdown image: marked for loading from its folder, as a player for video and audio, or replaced by its alt text.
function resolveImage(node: HastNode, folder: ReplyFolderContext, collected: InlineCollection, inLink: boolean): HastNode[] {
  const written = typeof node.properties?.src === 'string' ? node.properties.src : ''
  // A document's picture is the file beside it, whatever follows the path (GitHub's ?raw=true).
  const rawSrc = folder.document ? documentAddress(written, folder).replace(/^(?!https?:|data:)([^?#]*)[?#].*$/i, '$1') : written
  // A document's own paths are known places; a reply's bare names may be in several folders.
  const anchored = folder.document !== undefined || isAnchoredPath(rawSrc)
  const classified = classifyMarkdownImageSource(rawSrc, folder.roots, otherRootsOf(folder))
  if (classified.kind === 'external') return [node]
  const alt = altOf(node)
  if (classified.kind === 'blocked') return alt ? [altText(alt)] : []
  const rel = classified.relativePath
  if (classified.kind === 'local') {
    collected.markdownImagePaths.add(rel)
    node.properties = { ...(node.properties ?? {}), src: '', dataMdLocalPath: rel, ...(anchored ? { dataMdLocalAnchored: '' } : {}) }
    return [node]
  }
  // The first embed of a video or audio file becomes its player (a <video> or <audio> marker the Markdown components render); a
  // repeated embed links to the file instead, and inside a link (where a player cannot go) only the alt text stays.
  if (inLink) return alt ? [altText(alt)] : []
  if (collected.placedMedia.has(rel)) {
    return [makeMarkerLink(
      { dataMdLocalFile: rel, dataMdLocalOrigin: 'link', ...(anchored ? { dataMdLocalAnchored: '' } : {}) },
      [{ type: 'text', value: alt || nameOf(rel) }],
    )]
  }
  collected.placedMedia.add(rel)
  return [{
    type: 'element',
    tagName: classified.media,
    properties: { dataMdLocalMedia: rel, ...(anchored ? { dataMdLocalAnchored: '' } : {}), ...(alt ? { title: alt } : {}) },
    children: [],
  }]
}

// A Markdown link: marked when it names a file or directory on this computer.
function resolveLink(node: HastNode, folder: ReplyFolderContext, collected: InlineCollection) {
  const written = typeof node.properties?.href === 'string' ? node.properties.href : ''
  const href = documentAddress(written, folder)
  const anchored = folder.document !== undefined || isAnchoredPath(href)
  const classified = classifyMarkdownLinkHref(href, folder.roots, folder.rootsReady ?? true, otherRootsOf(folder))
  if (classified.kind === 'local') {
    if (!classified.trailingSlash && !isReplyImagePath(classified.relativePath)) {
      collected.filePaths.push({ relativePath: classified.relativePath, anchored })
    }
    node.properties = {
      ...(node.properties ?? {}),
      href: '',
      dataMdLocalFile: classified.relativePath,
      dataMdLocalOrigin: 'link',
      ...(anchored ? { dataMdLocalAnchored: '' } : {}),
      ...(classified.trailingSlash ? { dataMdLocalTrailingSlash: '' } : {}),
      ...(classified.suffix ? { dataMdLocalSuffix: classified.suffix } : {}),
    }
  } else if (classified.kind === 'local-dir') {
    node.properties = { ...(node.properties ?? {}), href: '', dataMdLocalDir: classified.relativePath, dataMdLocalOrigin: 'link' }
  } else if (classified.kind === 'outside') {
    node.properties = { ...(node.properties ?? {}), href: '', dataMdLocalOutside: 'link' }
  } else if (classified.kind === 'pending-root') {
    node.properties = { ...(node.properties ?? {}), href: '', dataMdLocalPending: '' }
  }
}

// A document's links and pictures, wherever they stand; its text stays as it is.
function resolveDocument(node: HastNode, folder: ReplyFolderContext, collected: InlineCollection, inLink = false) {
  node.children = node.children?.flatMap((child) => {
    if (isElement(child, 'img')) return resolveImage(child, folder, collected, inLink)
    if (isElement(child, 'a')) resolveLink(child, folder, collected)
    resolveDocument(child, folder, collected, inLink || isElement(child, 'a'))
    return [child]
  })
}

function transformInlineChildren(
  children: HastNode[],
  folder: ReplyFolderContext,
  collected: InlineCollection,
  inLink: boolean,
): HastNode[] {
  const rootsReady = folder.rootsReady ?? true
  const others = otherRootsOf(folder)
  const out: HastNode[] = []
  for (const child of children) {
    if (child.type === 'text') {
      if (inLink || !child.value) {
        out.push(child)
        continue
      }
      const parts = splitBareLocalPaths(child.value, folder.roots, rootsReady, others)
      if (parts.length === 1 && parts[0]!.kind === 'text') {
        out.push(child)
        continue
      }
      for (const part of parts) {
        if (part.kind === 'text') {
          out.push({ type: 'text', value: part.value })
        } else if (part.kind === 'local') {
          const imageRel = resolveAbsoluteLocalImage(part.raw, folder.roots, others)
          if (imageRel) collected.textPaths.push(imageRel)
          if (!part.trailingSlash && !isReplyImagePath(part.relativePath)) {
            collected.filePaths.push({
              relativePath: part.relativePath,
              anchored: isAnchoredPath(part.raw),
              ...(part.shorter && !isReplyImagePath(part.shorter.relativePath) ? { shorter: part.shorter.relativePath } : {}),
            })
          }
          out.push(
            makeMarkerLink(
              {
                dataMdLocalFile: part.relativePath,
                dataMdLocalOrigin: part.certain ? 'bare-certain' : 'bare-maybe',
                ...(part.shorter ? { dataMdLocalLead: part.shorter.lead, dataMdLocalShorter: part.shorter.relativePath } : {}),
                ...(isAnchoredPath(part.raw) ? { dataMdLocalAnchored: '' } : {}),
                ...(part.trailingSlash ? { dataMdLocalTrailingSlash: '' } : {}),
                ...(part.suffix ? { dataMdLocalSuffix: part.suffix } : {}),
              },
              [{ type: 'text', value: part.raw }],
            ),
          )
        } else if (part.kind === 'local-dir') {
          out.push(
            makeMarkerLink(
              { dataMdLocalDir: part.relativePath, dataMdLocalOrigin: 'bare-certain' },
              [{ type: 'text', value: part.raw }],
            ),
          )
        } else if (part.kind === 'outside') {
          out.push(makeMarkerLink({ dataMdLocalOutside: 'text' }, [{ type: 'text', value: part.raw }]))
        } else {
          out.push(makeMarkerLink({ dataMdLocalPending: '' }, [{ type: 'text', value: part.raw }]))
        }
      }
      continue
    }

    if (!isElement(child)) {
      out.push(child)
      continue
    }

    const tag = child.tagName ?? ''
    if (tag === 'pre') {
      out.push(child)
      continue
    }

    if (tag === 'img') {
      out.push(...resolveImage(child, folder, collected, inLink))
      continue
    }

    if (tag === 'code') {
      if (!inLink) {
        const rawText = textOf(child)
        const classified = classifyInlineCodePath(rawText, folder.roots, rootsReady, others)
        if (classified.kind === 'local') {
          const imageRel = resolveAbsoluteLocalImage(rawText, folder.roots, others)
          if (imageRel) collected.textPaths.push(imageRel)
          if (!classified.trailingSlash && !isReplyImagePath(classified.relativePath)) {
            collected.filePaths.push({ relativePath: classified.relativePath, anchored: isAnchoredPath(rawText) })
          }
          out.push(
            makeMarkerLink(
              {
                dataMdLocalFile: classified.relativePath,
                dataMdLocalOrigin: classified.certain ? 'code-certain' : 'code-maybe',
                ...(isAnchoredPath(rawText) ? { dataMdLocalAnchored: '' } : {}),
                ...(classified.trailingSlash ? { dataMdLocalTrailingSlash: '' } : {}),
              },
              [child],
            ),
          )
          continue
        }
        if (classified.kind === 'local-dir') {
          out.push(makeMarkerLink({ dataMdLocalDir: classified.relativePath, dataMdLocalOrigin: 'code-certain' }, [child]))
          continue
        }
        if (classified.kind === 'outside') {
          out.push(makeMarkerLink({ dataMdLocalOutside: 'text' }, [child]))
          continue
        }
        if (classified.kind === 'pending-root') {
          out.push(makeMarkerLink({ dataMdLocalPending: '' }, [child]))
          continue
        }
      }
      out.push(child)
      continue
    }

    if (tag === 'a') {
      resolveLink(child, folder, collected)
      if (child.children) {
        child.children = transformInlineChildren(child.children, folder, collected, true)
      }
      out.push(child)
      continue
    }

    if (child.children) {
      child.children = transformInlineChildren(child.children, folder, collected, inLink)
    }
    out.push(child)
  }
  return out
}

function markFencedPath(node: HastNode, folder: ReplyFolderContext, state: ReplyCardState) {
  const rootsReady = folder.rootsReady ?? true
  const text = textOf(node)
  const classified = classifyFencedPath(text, folder.roots, rootsReady, preLanguage(node), otherRootsOf(folder))
  if (classified.kind !== 'file') return
  const mention = { relativePath: classified.relativePath, anchored: isAnchoredPath(text) }
  const key = cardKey(mention, state.fallback)
  const duplicate = state.emittedCards.has(key)
  const candidate = cardCandidate(mention, state)
  const certain = classified.certain || candidate.certain
  if (!duplicate) state.emittedCards.add(key)
  node.properties = {
    ...(node.properties ?? {}),
    dataMdFencedFile: classified.relativePath,
    dataMdFencedCertain: certain ? '1' : '0',
    ...(candidate.anchored ? { dataMdFencedAnchored: '1' } : {}),
    ...(candidate.shadowOwn || candidate.shadowAt
      ? { dataMdFencedShadow: JSON.stringify({ shadowOwn: candidate.shadowOwn, shadowAt: candidate.shadowAt }) }
      : {}),
    ...(duplicate ? { dataMdFencedDuplicate: '1' } : {}),
  }
}

function insertBeforeSublist(item: HastNode, nodes: HastNode[]) {
  if (nodes.length === 0) return
  const itemChildren = item.children ?? []
  const firstSublist = itemChildren.findIndex((child) => isElement(child) && LISTS.has(child.tagName ?? ''))
  if (firstSublist >= 0) {
    item.children = [...itemChildren.slice(0, firstSublist), ...nodes, ...itemChildren.slice(firstSublist)]
  } else {
    item.children = [...itemChildren, ...nodes]
  }
}

function transformListItem(
  item: HastNode,
  folder: ReplyFolderContext,
  state: ReplyCardState,
): { imagePaths: string[]; fileCards: FileCardCandidate[] } {
  const collected = newInlineCollection(state)
  const fileCards: FileCardCandidate[] = []
  const flushDirectCards = () => {
    if (collected.filePaths.length === 0) return
    fileCards.push(...takeNewFileCards(collected.filePaths, state))
    collected.filePaths = []
  }

  const children = item.children ?? []
  const out: HastNode[] = []
  for (const child of children) {
    if (isElement(child, 'p')) {
      if (child.children) child.children = transformInlineChildren(child.children, folder, collected, false)
      out.push(child)
    } else if (isElement(child) && (LISTS.has(child.tagName ?? '') || child.tagName === 'blockquote' || child.tagName === 'table')) {
      flushDirectCards()
      transformBlockContainer(child, folder, state)
      out.push(child)
    } else if (isElement(child, 'pre')) {
      flushDirectCards()
      markFencedPath(child, folder, state)
      out.push(child)
    } else {
      out.push(...transformInlineChildren([child], folder, collected, false))
    }
  }
  flushDirectCards()
  item.children = out
  return {
    imagePaths: uniqueNew(collected.textPaths, collected.markdownImagePaths),
    fileCards,
  }
}

function transformTable(
  table: HastNode,
  folder: ReplyFolderContext,
  state: ReplyCardState,
): { imagePaths: string[]; filePaths: FileMention[] } {
  const collected = newInlineCollection(state)
  const walk = (node: HastNode) => {
    if (isElement(node, 'td') || isElement(node, 'th')) {
      if (node.children) node.children = transformInlineChildren(node.children, folder, collected, false)
      return
    }
    for (const child of node.children ?? []) walk(child)
  }
  walk(table)
  return {
    imagePaths: uniqueNew(collected.textPaths, collected.markdownImagePaths),
    filePaths: collected.filePaths,
  }
}

function transformBlockContainer(parent: HastNode, folder: ReplyFolderContext, state: ReplyCardState) {
  const children = parent.children
  if (!children?.length) return
  const out: HastNode[] = []

  for (const node of children) {
    if (!isElement(node)) {
      out.push(node)
      continue
    }
    const tag = node.tagName ?? ''

    if (tag === 'pre') {
      markFencedPath(node, folder, state)
      out.push(node)
      continue
    }

    if (tag === 'p' || HEADINGS.has(tag)) {
      const collected = newInlineCollection(state)
      if (node.children) node.children = transformInlineChildren(node.children, folder, collected, false)
      out.push(node)
      const imagePaths = uniqueNew(collected.textPaths, collected.markdownImagePaths)
      if (imagePaths.length > 0) out.push(makeStrip(imagePaths))
      const fileCards = takeNewFileCards(collected.filePaths, state)
      if (fileCards.length > 0) out.push(makeFileCards(fileCards))
      continue
    }

    if (LISTS.has(tag)) {
      const listChildren = node.children ?? []
      const perItem: { item: HastNode; imagePaths: string[]; fileCards: FileCardCandidate[] }[] = []
      for (const child of listChildren) {
        if (isElement(child, 'li')) {
          perItem.push({ item: child, ...transformListItem(child, folder, state) })
        }
      }
      const withImages = perItem.filter((entry) => entry.imagePaths.length > 0)
      const withCards = perItem.filter((entry) => entry.fileCards.length > 0)
      out.push(node)

      if (withImages.length >= 2) {
        // Several items in one list -> one row of thumbnails right after the list, keeping list items compact (and preserving
        // rehype-lead-label's side-by-side yellow labels).
        const merged = uniqueNew(withImages.flatMap((entry) => entry.imagePaths), new Set())
        if (merged.length > 0) out.push(makeStrip(merged))
      } else if (withImages.length === 1) {
        insertBeforeSublist(withImages[0]!.item, [makeStrip(withImages[0]!.imagePaths, true)])
      }

      if (withCards.length >= 2) {
        out.push(makeFileCards(withCards.flatMap((entry) => entry.fileCards)))
      } else if (withCards.length === 1) {
        insertBeforeSublist(withCards[0]!.item, [makeFileCards(withCards[0]!.fileCards, true)])
      }
      continue
    }

    if (tag === 'table') {
      const { imagePaths, filePaths } = transformTable(node, folder, state)
      out.push(node)
      if (imagePaths.length > 0) out.push(makeStrip(imagePaths))
      const fileCards = takeNewFileCards(filePaths, state)
      if (fileCards.length > 0) out.push(makeFileCards(fileCards))
      continue
    }

    if (tag === 'blockquote' || tag === 'div' || tag === 'section') {
      transformBlockContainer(node, folder, state)
      out.push(node)
      continue
    }

    out.push(node)
  }

  parent.children = out
}

// Resolve local folder files, directories, and images in an Agent or task node reply:
// - Paths resolve against the reply's own folder and, for absolute paths, its further folders (ReplyFolderContext.others);
// - Markdown images pointing inside the folder load through the folder content endpoint (outside paths become plain alt text);
// - Links, inline code, and bare paths inside the folder are marked for opening in the sandboxed raw view in a new tab (or the
//   Folder tab for directories), while paths outside the folder become non-clickable text with a tooltip;
// - Absolute image paths in inline code or bare text emit trailing thumbnail strips right after the paragraph or list;
// - Non-image local files emit deduplicated file-card strips after their block (and path-only fenced code blocks are marked for
//   replacement by a card or suppression when already shown earlier in the reply);
// - Video and audio embeds become players where they stand, one per file; a media file only named in text gets a player card
//   in the strip instead, unless the reply embeds it somewhere.
// In a document (ReplyFolderContext.document) only links and images are resolved, from the document's own directory.
export function rehypeLocalFiles(folder: ReplyFolderContext) {
  return (tree: HastNode) => {
    if (folder.document) {
      resolveDocument(tree, folder, { textPaths: [], markdownImagePaths: new Set(), filePaths: [], placedMedia: new Set() })
      return
    }
    const { certain, namedOwn, namedAbs, mentioned } = collectCertainFilePaths(tree, folder)
    const state: ReplyCardState = {
      fallback: hasFallback(folder),
      certainCards: certain,
      namedOwn,
      namedAbs,
      mentioned,
      emittedCards: collectEmbeddedMedia(tree, folder),
      placedMedia: new Set(),
    }
    transformBlockContainer(tree, folder, state)
  }
}
