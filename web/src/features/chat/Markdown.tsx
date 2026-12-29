import { createContext, memo, useContext, useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { ImageOffIcon } from 'lucide-react'
import ReactMarkdown, { type Components, type ExtraProps } from 'react-markdown'
import { Link as RouterLink, useInRouterContext } from 'react-router'
import rehypeHighlight from 'rehype-highlight'
import remarkCjkFriendly from 'remark-cjk-friendly/parseOnly'
import remarkCjkFriendlyGfmStrikethrough from 'remark-cjk-friendly-gfm-strikethrough/parseOnly'
import remarkGfm from 'remark-gfm'
import { useDrawingLink } from '@/features/drawings/links'
import { rehypeDrawings } from '@/features/drawings/rehype-drawings'
import { ReplyDrawingCard, ReplyDrawingLink } from '@/features/drawings/ReplyDrawing'
import { panelClick, useOpenFile } from '@/features/file-panel/open-file'
import { ImagePreviewDialog } from '@/features/images/ImagePreview'
import { isConsoleAddress } from '@/lib/console-address'
import { cn } from '@/lib/utils'
import { FileCardList, LocalFileCardStrip, MediaCard, MissingFileCard } from './FileCards'
import { MermaidBlock } from './MermaidBlock'
import { cardGivesWay, createLocalProbeStore, useLocalEntryStatus, type LocalProbeStore, type ShorterName } from './local-files'
import { isAbsoluteReplyPath, useLocalFolderImage, useLocalFolderImages, type ReplyFolderContext } from './local-images'
import { rehypeImageRows } from './rehype-image-rows'
import { rehypeLeadLabel } from './rehype-lead-label'
import { rehypeLocalFiles, type FileCardCandidate } from './rehype-local-files'
import { remarkBreakTags } from './remark-break-tags'
import { remarkHttpLinks } from './remark-http-links'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { t } from '@/i18n'
import { copyText } from '@/lib/clipboard'
import { useCopiedFlag } from '@/lib/use-copied-flag'
import { useSkin } from '@/theme/store'

// react-markdown passes the syntax tree node to custom components as node, which must not be passed through to the DOM.
function withoutNode<T extends ExtraProps>({ node, ...props }: T) {
  void node
  return props
}

const MarkdownSource = createContext({ text: '', streaming: false })
const InsideLink = createContext(false)
const ReplyFolder = createContext<ReplyFolderContext | undefined>(undefined)
const ProbeStore = createContext<LocalProbeStore | null>(null)

function nodeText(node: ExtraProps['node']): string {
  return node?.children.map(child => child.type === 'text' ? child.value : child.type === 'element' ? nodeText(child) : '').join('') ?? ''
}

// The code block's language comes from the language-* class name that rehype-highlight keeps; nothing is shown when no language is given.
function codeLanguage(node: ExtraProps['node']): string | null {
  const code = node?.children.find((child) => child.type === 'element' && child.tagName === 'code')
  const classes = code?.type === 'element' ? code.properties.className : undefined
  const language = Array.isArray(classes) ? classes.map(String).find((name) => name.startsWith('language-')) : undefined
  return language ? language.slice('language-'.length) : null
}

type MarkdownCodeBlockProps = ComponentProps<'pre'> & ExtraProps & {
  'data-md-fenced-file'?: string
  'data-md-fenced-certain'?: string
  'data-md-fenced-duplicate'?: string
  'data-md-fenced-anchored'?: string
  'data-md-fenced-shadow'?: string
}

// The shadow of a bare fenced path (FileCardCandidate.shadowOwn / shadowAt), from its data attribute.
function parseFencedShadow(raw: string | undefined): { shadowOwn?: boolean; shadowAt?: string[] } {
  if (!raw) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return {}
    const { shadowOwn, shadowAt } = parsed as Record<string, unknown>
    return {
      shadowOwn: shadowOwn === true,
      shadowAt: Array.isArray(shadowAt) ? shadowAt.filter((item): item is string => typeof item === 'string') : undefined,
    }
  } catch {
    return {}
  }
}

function FencedPathCodeBlock({
  relativePath,
  certain,
  duplicate,
  anchored,
  shadow,
  language,
  preProps,
}: {
  relativePath: string
  certain: boolean
  duplicate: boolean
  anchored: boolean
  shadow: { shadowOwn?: boolean; shadowAt?: string[] }
  language: string | null
  preProps: ComponentProps<'pre'>
}) {
  const folder = useContext(ReplyFolder)
  const { streaming } = useContext(MarkdownSource)
  const store = useContext(ProbeStore)
  const status = useLocalEntryStatus(folder, relativePath, false, streaming, store, anchored)

  if (!streaming && status !== 'loading' && folder) {
    // A bare name naming a file the reply also names by its path: that mention has the file's card.
    if ((status.kind === 'file' || status.kind === 'missing') && cardGivesWay(folder, shadow, status)) return null
    if (status.kind === 'file' && folder.rawURL) {
      if (duplicate) return null
      return <FileCardList cards={[{ relativePath: status.at ?? relativePath, state: 'ready', size: status.size }]} folder={folder} />
    }
    if (status.kind === 'missing' && certain) {
      if (duplicate) return null
      return <FileCardList cards={[{ relativePath, state: 'missing' }]} folder={folder} />
    }
  }
  return <PlainCodeBlock language={language} preProps={preProps} />
}

// Code block: semantic code surface with hairline border (Plate keeps riso blue with halftone dots and pink print shadow).
// What gets copied is taken from the rendered text, i.e. the original code, without highlighting markup.
function PlainCodeBlock({ language, preProps }: { language: string | null; preProps: ComponentProps<'pre'> }) {
  const ref = useRef<HTMLPreElement>(null)
  const [copied, flashCopied] = useCopiedFlag()
  const copy = async () => {
    const ok = await copyText(ref.current?.querySelector('code')?.textContent ?? ref.current?.textContent ?? '')
    if (!ok) return
    flashCopied()
  }
  return (
    <div className="min-w-0 overflow-hidden rounded-card border border-code-border bg-code-bg text-code-fg">
      <div className="flex items-center justify-between gap-3 border-b border-code-border px-4 py-2">
        <span className="font-mono text-[11.5px] font-semibold text-code-muted">{language}</span>
        <button
          type="button"
          className="inline-flex min-h-7 shrink-0 cursor-pointer items-center rounded-stamp border border-hairline-strong bg-surface-control px-2.5 text-xs font-medium text-ink hover:bg-surface-hover focus-visible:shadow-focus"
          onClick={() => void copy()}
        >
          {copied ? t.common.copied : t.chat.copyCode}
        </button>
      </div>
      <pre ref={ref} {...preProps} />
    </div>
  )
}

function CodeBlock(allProps: MarkdownCodeBlockProps) {
  const { text, streaming } = useContext(MarkdownSource)
  const language = codeLanguage(allProps.node)
  const {
    'data-md-fenced-file': fencedFile,
    'data-md-fenced-certain': fencedCertain,
    'data-md-fenced-duplicate': fencedDuplicate,
    'data-md-fenced-anchored': fencedAnchored,
    'data-md-fenced-shadow': fencedShadow,
    ...props
  } = withoutNode(allProps)
  if (language?.toLowerCase() === 'mermaid') {
    const node = allProps.node
    const original = text.slice(node?.position?.start.offset, node?.position?.end.offset)
    const lines = original.split(/\r?\n/)
    const opening = lines[0]?.match(/^\s*(?:>\s*)?(`{3,}|~{3,})/)
    const last = lines.at(-1)?.trim() ?? ''
    const closed = opening !== null && opening !== undefined && lines.length > 1 && new RegExp(`^${opening[1][0]}{${opening[1].length},}\\s*$`).test(last.replace(/^>\s*/, ''))
    return <MermaidBlock source={nodeText(node).replace(/\n$/, '') + '\n'} pending={streaming && !closed} />
  }
  if (fencedFile !== undefined) {
    return (
      <FencedPathCodeBlock
        relativePath={fencedFile}
        certain={fencedCertain === '1'}
        duplicate={fencedDuplicate === '1'}
        anchored={fencedAnchored === '1'}
        shadow={parseFencedShadow(fencedShadow)}
        language={language}
        preProps={props}
      />
    )
  }
  return <PlainCodeBlock language={language} preProps={props} />
}

type LocalOrigin = 'link' | 'code-certain' | 'code-maybe' | 'bare-certain' | 'bare-maybe'

type MarkdownLinkProps = ComponentProps<'a'> & ExtraProps & {
  'data-md-folder-link'?: string
  'data-md-local-file'?: string
  'data-md-local-dir'?: string
  'data-md-local-origin'?: LocalOrigin
  'data-md-local-trailing-slash'?: string
  'data-md-local-anchored'?: string
  'data-md-local-suffix'?: string
  'data-md-local-lead'?: string
  'data-md-local-shorter'?: string
  'data-md-local-outside'?: string
  'data-md-local-pending'?: string
}

function blockedLinkProps(
  reason: 'outside' | 'missing' | 'too-large' | 'unavailable',
  fromLink: boolean,
  maxBytes?: number,
) {
  const title =
    reason === 'outside'
      ? t.folders.replyLinks.outside
      : reason === 'missing'
        ? t.folders.replyLinks.missing
        : reason === 'too-large' && maxBytes !== undefined
          ? t.folders.file.tooLarge(maxBytes)
          : t.folders.replyLinks.unavailable
  return {
    title,
    'data-md-local-blocked': reason,
    className: cn('cursor-help', fromLink && 'text-ink-500 underline decoration-dotted underline-offset-3'),
  }
}

function LocalDirLink({
  relativePath,
  title,
  fromLink,
  children,
}: {
  relativePath: string
  title?: string
  fromLink: boolean
  children: ReactNode
}) {
  const folder = useContext(ReplyFolder)
  const inRouter = useInRouterContext()
  const href = folder?.folderLink?.(relativePath)
  if (href === undefined) {
    return fromLink ? <span {...blockedLinkProps('unavailable', true)}>{children}</span> : <span>{children}</span>
  }
  const tooltip = title ?? t.folders.openInFolder
  const body = <InsideLink.Provider value={true}>{children}</InsideLink.Provider>
  if (inRouter) {
    return <RouterLink to={href} title={tooltip} data-md-folder-link={relativePath}>{body}</RouterLink>
  }
  return <a href={href} title={tooltip} data-md-folder-link={relativePath}>{body}</a>
}

function LocalFileLink({
  relativePath,
  trailingSlash,
  anchored,
  suffix,
  origin,
  title,
  shorter,
  children,
}: {
  relativePath: string
  trailingSlash: boolean
  // Written as an absolute path or file:// URL: checked in its own folder only.
  anchored: boolean
  suffix: string
  origin: LocalOrigin
  title?: string
  // A bare name's shorter reading (see ShorterName): when the whole name is not a file or folder, its lead stays text and the rest
  // links as that name.
  shorter?: ShorterName
  children: ReactNode
}) {
  const folder = useContext(ReplyFolder)
  const { streaming } = useContext(MarkdownSource)
  const store = useContext(ProbeStore)
  const openFile = useOpenFile()
  const status = useLocalEntryStatus(folder, relativePath, trailingSlash, streaming, store, anchored)
  const drawing = useDrawingLink(status !== 'loading' && status.kind === 'file' ? folder?.rawURL?.(status.at ?? relativePath) : undefined)
  const fromLink = origin === 'link'
  const certain = origin === 'link' || origin === 'code-certain' || origin === 'bare-certain'

  if (status === 'loading') return <span>{children}</span>
  if (shorter && status.kind !== 'file' && status.kind !== 'dir' && status.kind !== 'too-large') {
    const text = typeof children === 'string' ? children : Array.isArray(children) && typeof children[0] === 'string' ? children.join('') : null
    const rest = text?.startsWith(shorter.lead) ? text.slice(shorter.lead.length) : shorter.relativePath
    return (
      <>
        {shorter.lead}
        <LocalFileLink relativePath={shorter.relativePath} trailingSlash={false} anchored={false} suffix={suffix} origin={origin} title={title}>
          {rest}
        </LocalFileLink>
      </>
    )
  }
  if (status.kind === 'file' && folder?.rawURL) {
    const at = status.at ?? relativePath
    const href = drawing?.href ?? `${folder.rawURL(at)}${suffix}`
    const openInPanel = drawing?.onClick ?? panelClick(openFile, folder, at, suffix)
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        title={title ?? (openInPanel ? at : t.folders.openInNewTab)}
        data-md-raw-link={at}
        onClick={openInPanel}
      >
        <InsideLink.Provider value={true}>{children}</InsideLink.Provider>
      </a>
    )
  }
  if (status.kind === 'dir') {
    const at = status.at ?? relativePath
    if (folder?.folderLink?.(at) !== undefined) {
      return <LocalDirLink relativePath={at} title={title} fromLink={fromLink}>{children}</LocalDirLink>
    }
    return certain ? <span {...blockedLinkProps('unavailable', fromLink)}>{children}</span> : <span>{children}</span>
  }
  if (!certain) return <span>{children}</span>
  return (
    <span {...blockedLinkProps(status.kind === 'file' ? 'unavailable' : status.kind, fromLink, folder?.maxBytes)}>
      {children}
    </span>
  )
}

// Links: once urlTransform has emptied a dangerous protocol, the link is shown as text; only absolute http(s) and mailto links open in
// a new tab, while in-page anchors (e.g. footnotes) jump within the current page. Local folder files open in the panel beside the
// conversation, or as their sandboxed raw view in a new tab where there is no panel or it has no viewer for them; directories navigate
// via React Router into the Folder tab, and outside/missing paths stay non-clickable text with a tooltip. So does any path in a text
// without a folder, unless it is a page of the console (ConsoleLink).
function Link(allProps: MarkdownLinkProps) {
  const {
    href,
    children,
    'data-md-folder-link': folderLinkAttr,
    'data-md-local-file': localFile,
    'data-md-local-dir': localDir,
    'data-md-local-origin': localOrigin,
    'data-md-local-trailing-slash': trailingSlash,
    'data-md-local-anchored': localAnchored,
    'data-md-local-suffix': suffix,
    'data-md-local-lead': localLead,
    'data-md-local-shorter': localShorter,
    'data-md-local-outside': localOutside,
    'data-md-local-pending': localPending,
    ...props
  } = withoutNode(allProps)
  const inRouter = useInRouterContext()

  if (localPending !== undefined) return <span>{children}</span>
  if (localOutside !== undefined) {
    return <span {...blockedLinkProps('outside', localOutside === 'link')}>{children}</span>
  }
  if (localDir !== undefined) {
    return <LocalDirLink relativePath={localDir} title={props.title} fromLink={localOrigin === 'link'}>{children}</LocalDirLink>
  }
  if (localFile !== undefined) {
    return (
      <LocalFileLink
        relativePath={localFile}
        trailingSlash={trailingSlash !== undefined}
        anchored={localAnchored !== undefined}
        suffix={suffix ?? ''}
        origin={localOrigin ?? 'link'}
        title={props.title}
        shorter={localLead !== undefined && localShorter !== undefined ? { lead: localLead, relativePath: localShorter } : undefined}
      >
        {children}
      </LocalFileLink>
    )
  }

  if (!href) return <span title={props.title}>{children}</span>
  const body = <InsideLink.Provider value={true}>{children}</InsideLink.Provider>
  if (folderLinkAttr !== undefined) {
    const title = props.title ?? t.folders.openInFolder
    if (inRouter) {
      return <RouterLink {...props} to={href} title={title} data-md-folder-link={folderLinkAttr}>{body}</RouterLink>
    }
    return <a {...props} href={href} title={title} data-md-folder-link={folderLinkAttr}>{body}</a>
  }
  if (/^(https?:\/\/|mailto:)/i.test(href)) return <a {...props} href={href} target="_blank" rel="noopener noreferrer">{body}</a>
  if (href.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(href)) return <a {...props} href={href}>{body}</a>
  if (isConsoleAddress(href)) return <ConsoleLink {...props} href={href}>{body}</ConsoleLink>
  return <span title={props.title ?? readablePath(href)}>{children}</span>
}

// A link to a page of the console opens in place, and one to a drawing opens the drawing beside the page.
function ConsoleLink({ href, ...props }: ComponentProps<'a'> & { href: string }) {
  const inRouter = useInRouterContext()
  const drawing = useDrawingLink(href)
  return inRouter && !drawing ? <RouterLink {...props} to={href} data-md-console-link /> : <a {...props} href={href} onClick={drawing?.onClick} />
}

// The path as it was written: Markdown percent-encodes the characters that an address cannot have.
function readablePath(href: string): string {
  try {
    return decodeURI(href)
  } catch {
    return href
  }
}

type MarkdownImageProps = ComponentProps<'img'> & ExtraProps & {
  'data-md-block-image'?: string
  'data-md-local-path'?: string
  'data-md-local-anchored'?: string
}

// Shared clickable thumbnail + lightbox preview used by both external Markdown images and local folder images.
function ReplyImageThumbnail({
  src,
  alt,
  title,
  className,
  block = false,
  originalHref,
  onError,
  imgProps,
}: {
  src: string
  alt: string
  title?: string
  className?: string
  block?: boolean
  originalHref?: string
  onError?: () => void
  imgProps?: Omit<ComponentProps<'img'>, 'src' | 'alt' | 'title' | 'className' | 'loading' | 'referrerPolicy' | 'onError'>
}) {
  const insideLink = useContext(InsideLink)
  const [open, setOpen] = useState(false)
  const tooltip = alt || title || undefined

  const image = (
    <img
      {...imgProps}
      src={src}
      alt={alt}
      title={tooltip}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={onError}
      className={cn(
        'block h-auto max-h-[240px] w-auto max-w-full',
        insideLink && 'max-w-[min(100%,360px)] rounded-input border border-ink/20 bg-white',
        insideLink && block && 'mt-1.5',
        className,
      )}
    />
  )

  if (insideLink) return image

  return (
    <>
      <button
        type="button"
        aria-label={alt ? t.images.enlarge(alt) : t.images.enlargeUnnamed}
        title={tooltip}
        onClick={() => setOpen(true)}
        data-md-image
        data-md-block-image={block ? '' : undefined}
        className={cn(
          block ? 'mt-1.5 block' : 'inline-block align-top',
          'max-w-[min(100%,360px)] cursor-zoom-in overflow-hidden rounded-input border border-ink/20 bg-white p-0 outline-none hover:border-ink/40 focus-visible:shadow-focus',
        )}
      >
        {image}
      </button>
      <ImagePreviewDialog
        open={open}
        onOpenChange={setOpen}
        src={src}
        alt={alt}
        title={alt || t.images.unnamed}
        referrerPolicy="no-referrer"
        showOriginal
        originalHref={originalHref}
      />
    </>
  )
}

// Local Markdown image loaded through the content endpoint of the folder it is in: missing files, outside paths, or files over the
// preview limit show no thumbnail (keeping alt text only when present). A bare name (not anchored, see isAnchoredPath) waits until the
// reply's folders are known and, when further folders take bare names, is looked for as links are: the first folder that has it is
// where it loads from. Its name is complete once the image is parsed, so it is looked for while the reply still streams.
function LocalFolderImage({
  relativePath,
  anchored,
  alt,
  title,
  className,
  block,
}: {
  relativePath: string
  anchored: boolean
  alt: string
  title?: string
  className?: string
  block: boolean
}) {
  const folder = useContext(ReplyFolder)
  const store = useContext(ProbeStore)
  const bare = !anchored && !isAbsoluteReplyPath(relativePath)
  const lookup = bare && Boolean(folder && (folder.rootsReady === false || folder.others?.some((other) => other.relativeNames)))
  const found = useLocalEntryStatus(lookup ? folder : undefined, relativePath, false, false, store)
  const waiting = lookup && found === 'loading'
  const missing = lookup && found !== 'loading' && found.kind === 'missing'
  const path = lookup && found !== 'loading' && 'at' in found && found.at ? found.at : relativePath
  const { status, src, contentURL } = useLocalFolderImage(waiting || missing ? undefined : folder, path)
  const [brokenSrc, setBrokenSrc] = useState<string | null>(null)

  if (waiting || status === 'loading') return null
  if (status === 'error' || !src || brokenSrc === src) {
    return alt ? <span>{alt}</span> : null
  }
  return (
    <ReplyImageThumbnail
      src={src}
      alt={alt}
      title={title}
      className={className}
      block={block}
      originalHref={folder?.rawURL?.(path) ?? contentURL ?? undefined}
      onError={() => setBrokenSrc(src)}
    />
  )
}

type MarkdownMediaProps = (ComponentProps<'video'> | ComponentProps<'audio'>) & ExtraProps & {
  'data-md-local-media'?: string
  'data-md-local-anchored'?: string
}

// A local video or audio embed (![](clip.mp4)), marked by rehypeLocalFiles: its player stands where the embed is, once the file is
// known to exist; a missing file shows the not-found card, and nothing is mounted while the reply streams.
function LocalMediaEmbed(allProps: MarkdownMediaProps) {
  const { 'data-md-local-media': relativePath, 'data-md-local-anchored': anchored, title } = withoutNode(allProps)
  const folder = useContext(ReplyFolder)
  const { streaming } = useContext(MarkdownSource)
  const store = useContext(ProbeStore)
  const status = useLocalEntryStatus(folder, relativePath ?? '', false, streaming, store, anchored !== undefined)
  if (relativePath === undefined || !folder || streaming || status === 'loading') return null
  if (status.kind === 'file' && folder.rawURL) {
    return <MediaCard relativePath={status.at ?? relativePath} size={status.size} label={title} folder={folder} />
  }
  if (status.kind === 'missing') return <MissingFileCard relativePath={relativePath} />
  return title ? <span>{title}</span> : null
}

function parseStripPaths(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

// Thumbnails attached right after a paragraph or list that named local image paths in inline code or bare text.
// Files that are missing, outside, or over the preview limit are omitted; when nothing loads, nothing is rendered.
function LocalImageStrip({ paths, inline }: { paths: string[]; inline: boolean }) {
  const folder = useContext(ReplyFolder)
  const loaded = useLocalFolderImages(folder, paths)
  const [broken, setBroken] = useState<ReadonlySet<string>>(() => new Set())
  const visible = loaded.filter((item) => !broken.has(item.src))
  if (visible.length === 0) return null

  const markBroken = (src: string) => setBroken((prev) => (prev.has(src) ? prev : new Set([...prev, src])))

  if (visible.length === 1) {
    const item = visible[0]!
    return (
      <div data-md-local-images className={inline ? 'mt-2' : undefined}>
        <ReplyImageThumbnail
          src={item.src}
          alt={item.alt}
          originalHref={folder?.rawURL?.(item.relativePath) ?? item.contentURL}
          onError={() => markBroken(item.src)}
        />
      </div>
    )
  }

  return (
    <div data-md-local-images className={cn('md-image-row-wrap', inline && 'mt-2')}>
      <div className="md-image-row" data-md-image-row="" data-count={String(visible.length)}>
        {visible.map((item) => (
          <div key={item.relativePath} className="md-image-item">
            <ReplyImageThumbnail
              src={item.src}
              alt={item.alt}
              originalHref={folder?.rawURL?.(item.relativePath) ?? item.contentURL}
              onError={() => markBroken(item.src)}
            />
          </div>
        ))}
      </div>
    </div>
  )
}

function parseFileCardCandidates(raw: string): FileCardCandidate[] {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (item): item is FileCardCandidate =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as Record<string, unknown>).relativePath === 'string' &&
        typeof (item as Record<string, unknown>).certain === 'boolean',
    )
  } catch {
    return []
  }
}

type MarkdownDivProps = ComponentProps<'div'> & ExtraProps & {
  'data-md-local-strip'?: string
  'data-md-local-strip-inline'?: string
  'data-md-file-cards'?: string
  'data-md-file-cards-inline'?: string
}

function MarkdownDiv(allProps: MarkdownDivProps) {
  const folder = useContext(ReplyFolder)
  const { streaming } = useContext(MarkdownSource)
  const store = useContext(ProbeStore)
  const {
    'data-md-local-strip': strip,
    'data-md-local-strip-inline': inlineAttr,
    'data-md-file-cards': fileCards,
    'data-md-file-cards-inline': fileCardsInline,
    ...props
  } = withoutNode(allProps)
  if (strip !== undefined) {
    return <LocalImageStrip paths={parseStripPaths(strip)} inline={inlineAttr !== undefined} />
  }
  if (fileCards !== undefined) {
    return (
      <LocalFileCardStrip
        candidates={parseFileCardCandidates(fileCards)}
        folder={folder}
        streaming={streaming}
        store={store}
        inline={fileCardsInline !== undefined}
      />
    )
  }
  return <div {...props} />
}

// Reply images render as rounded thumbnails capped at 240px high and 360px wide, keeping aspect ratio; click or Enter opens the shared
// preview dialog. Images that fail to load (or have a blocked URL) show their alt text in a small box instead of an empty frame.
function Image(allProps: MarkdownImageProps) {
  const {
    src,
    alt = '',
    title,
    className,
    'data-md-block-image': blockAttr,
    'data-md-local-path': localPath,
    'data-md-local-anchored': localAnchored,
    ...props
  } = withoutNode(allProps)
  const block = blockAttr !== undefined
  const [failedSrc, setFailedSrc] = useState<string | null>(null)

  if (localPath !== undefined) {
    return (
      <LocalFolderImage
        relativePath={localPath}
        anchored={localAnchored !== undefined}
        alt={alt}
        title={title}
        className={className}
        block={block}
      />
    )
  }

  const failed = !src || failedSrc === src
  const tooltip = alt || title || undefined

  if (failed) {
    return (
      <span
        role="img"
        aria-label={alt || t.images.loadFailed}
        title={tooltip}
        data-md-image-error
        data-md-block-image={block ? '' : undefined}
        className={cn(
          block ? 'mt-1.5 flex w-fit' : 'inline-flex align-top',
          'max-w-[min(100%,360px)] items-center gap-2 rounded-input border border-dashed border-ink/25 bg-paper px-3 py-2 text-[13px] leading-snug text-ink-500',
        )}
      >
        <ImageOffIcon aria-hidden="true" className="size-4 shrink-0" />
        <span className="min-w-0 break-words">{alt || t.images.loadFailed}</span>
      </span>
    )
  }

  return (
    <ReplyImageThumbnail
      src={src}
      alt={alt}
      title={title}
      className={className}
      block={block}
      onError={() => setFailedSrc(src)}
      imgProps={props}
    />
  )
}

// A plugin's README doesn't live in the console: relative links have nowhere to resolve to, so only their text is shown; absolute
// links and in-page anchors (e.g. footnotes) behave as in replies.
function ReadmeLink(allProps: ComponentProps<'a'> & ExtraProps) {
  const href = allProps.href
  if (href && (/^(https?:\/\/|mailto:)/i.test(href) || href.startsWith('#'))) return <Link {...allProps} />
  const { title, children } = withoutNode(allProps)
  return <span title={title}>{children}</span>
}

// Images in a README aren't loaded; only their alt text is shown.
function AltText(allProps: ComponentProps<'img'> & ExtraProps) {
  const { alt } = withoutNode(allProps)
  return alt ? <span>{alt}</span> : null
}

// Tables use the console's table components, whose wrapper can scroll horizontally on its own.
const tableComponents = {
  table: (props: ComponentProps<'table'> & ExtraProps) => <Table {...withoutNode(props)} />,
  thead: (props: ComponentProps<'thead'> & ExtraProps) => <TableHeader {...withoutNode(props)} />,
  tbody: (props: ComponentProps<'tbody'> & ExtraProps) => <TableBody {...withoutNode(props)} />,
  tr: (props: ComponentProps<'tr'> & ExtraProps) => <TableRow {...withoutNode(props)} />,
  th: (props: ComponentProps<'th'> & ExtraProps) => <TableHead {...withoutNode(props)} />,
  td: (props: ComponentProps<'td'> & ExtraProps) => <TableCell {...withoutNode(props)} />,
}

// The two elements rehypeDrawings makes, which are no HTML.
const drawingComponents = { 'drawing-card': ReplyDrawingCard, 'drawing-link': ReplyDrawingLink } as Components

// The output cursor while replying: blinks in 1s steps; with reduced motion it stops blinking and stays on.
const cursorClass = 'riso-cursor ml-1 inline-block h-[1.15em] w-2 bg-ink align-[-0.2em] motion-reduce:animate-none'

export function Cursor() {
  return <span aria-hidden="true" className={cursorClass} />
}

type HastNode = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: HastNode[] }

// The footnote heading's id is always footnote-label and isn't affected by clobberPrefix; here it and the aria-describedby that
// references it get this reply's prefix.
function rehypePrefixFootnoteLabel(prefix: string) {
  const id = prefix + 'footnote-label'
  const visit = (node: HastNode) => {
    const properties = node.properties
    if (properties?.id === 'footnote-label') properties.id = id
    if (Array.isArray(properties?.ariaDescribedBy)) {
      properties.ariaDescribedBy = properties.ariaDescribedBy.map((v) => (v === 'footnote-label' ? id : v))
    }
    node.children?.forEach(visit)
  }
  return visit
}

const TEXT_BLOCKS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'])
const CONTAINERS = new Set(['ul', 'ol', 'li', 'blockquote'])

const isAttachmentStrip = (node: HastNode) =>
  node.type === 'element' &&
  node.tagName === 'div' &&
  (node.properties?.dataMdFileCards !== undefined || node.properties?.dataMdLocalStrip !== undefined)

// Insert the output cursor at the end of the last paragraph of text (searching inward through lists and blockquotes), on the same
// line as the text; when the last block is a code block, table or the like, put it after that block.
function rehypeCursor() {
  return (tree: HastNode) => {
    let parent = tree
    for (;;) {
      const last = parent.children?.findLast(
        (child) => (!isAttachmentStrip(child) && child.type === 'element') || (child.type === 'text' && child.value?.trim()),
      )
      if (last?.type !== 'element' || !last.tagName || !(TEXT_BLOCKS.has(last.tagName) || CONTAINERS.has(last.tagName))) break
      parent = last
      if (TEXT_BLOCKS.has(last.tagName)) break
    }
    const cursor: HastNode = { type: 'element', tagName: 'span', properties: { ariaHidden: 'true', className: cursorClass.split(' ') }, children: [] }
    const existing = parent.children ?? []
    let insertAt = existing.length
    while (insertAt > 0 && isAttachmentStrip(existing[insertAt - 1]!)) insertAt--
    parent.children = [...existing.slice(0, insertAt), cursor, ...existing.slice(insertAt)]
  }
}

// Replies are rendered as Markdown. Raw HTML is not enabled: HTML in a reply is shown as text and scripts never run (only a bare
// <br> tag becomes a line break, see remark-break-tags);
// links go through react-markdown's default urlTransform, which filters out dangerous protocols.
// Each reply renders separately, and footnote ids get this instance's prefix, so ids don't collide when several replies all use [^1].
// When cursor is true (reply in progress), the output cursor shows at the end of the text; when readme is true, relative links and
// images are handled as for a plugin README.
// leadLabels: in the Plate skin, the bold word at the start of a list item becomes a small label; in the default mono skin, bold stays
// plain inline text with its punctuation intact. Disabled for documents (plugin READMEs, Markdown files in folders).
export const Markdown = memo(function Markdown({
  text,
  cursor = false,
  readme = false,
  leadLabels = !readme,
  folder,
}: {
  text: string
  cursor?: boolean
  readme?: boolean
  leadLabels?: boolean
  folder?: ReplyFolderContext
}) {
  const skin = useSkin()
  const useLeadLabels = leadLabels && skin === 'plate'
  const prefix = `md-${useId().replace(/[^\w-]/g, '')}-`
  const localFolder = readme ? undefined : folder
  const [probeStore] = useState<LocalProbeStore>(() => createLocalProbeStore())
  useEffect(() => {
    probeStore.activate()
    return () => probeStore.abort()
  }, [probeStore])
  return (
    <MarkdownSource.Provider value={{ text, streaming: cursor }}>
    <ReplyFolder.Provider value={localFolder}>
    <ProbeStore.Provider value={probeStore}>
    <div className="markdown">
      <ReactMarkdown
        // remarkCjkFriendlyGfmStrikethrough must run after remarkGfm so it overrides GFM's strikethrough tokenizer.
        remarkPlugins={[remarkGfm, remarkCjkFriendly, remarkCjkFriendlyGfmStrikethrough, remarkHttpLinks, [remarkBreakTags, { streaming: cursor }]]}
        remarkRehypeOptions={{
          clobberPrefix: prefix,
          footnoteLabel: t.chat.footnoteLabel,
          footnoteBackLabel: (referenceIndex, rereferenceIndex) => t.chat.footnoteBackLabel(referenceIndex + 1, rereferenceIndex),
        }}
        // Drawings come first: their address would be taken for a path on the computer.
        // Local file and image resolution runs before image rows so local Markdown images participate in wrapping rows; image rows run
        // before the cursor so streaming doesn't break a row; labels run after the cursor so the cursor stays at the end of the text.
        rehypePlugins={[
          [rehypeHighlight, { detect: false, ignore: ['mermaid'] }],
          [rehypePrefixFootnoteLabel, prefix],
          ...(readme ? [] : [[rehypeDrawings, { streaming: cursor }] as [typeof rehypeDrawings, { streaming: boolean }]]),
          ...(localFolder ? [[rehypeLocalFiles, localFolder] as [typeof rehypeLocalFiles, ReplyFolderContext]] : []),
          ...(readme ? [] : [rehypeImageRows]),
          ...(cursor ? [rehypeCursor] : []),
          ...(useLeadLabels ? [rehypeLeadLabel] : []),
        ]}
        components={{
          pre: CodeBlock,
          a: readme ? ReadmeLink : Link,
          img: readme ? AltText : Image,
          div: MarkdownDiv,
          video: LocalMediaEmbed,
          audio: LocalMediaEmbed,
          ...tableComponents,
          ...drawingComponents,
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
    </ProbeStore.Provider>
    </ReplyFolder.Provider>
    </MarkdownSource.Provider>
  )
})
