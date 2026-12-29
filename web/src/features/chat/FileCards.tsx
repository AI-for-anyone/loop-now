import { useState, type FocusEvent } from 'react'
import { Link as RouterLink, useInRouterContext } from 'react-router'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { useDrawingLink } from '@/features/drawings/links'
import { panelClick, useOpenFile } from '@/features/file-panel/open-file'
import { nameOf } from '@/features/folders/folder-source'
import { t } from '@/i18n'
import { fileCardAppearance, formatFileCardSize, type FileCardGlyph } from './file-cards'
import { cardGivesWay, useLocalEntryStatuses, type LocalProbeStore } from './local-files'
import { replyMediaKind, type ReplyFolderContext } from './local-images'
import type { FileCardCandidate } from './rehype-local-files'

export const MAX_VISIBLE_FILE_CARDS = 6

function FileCardGlyphIcon({ glyph }: { glyph: FileCardGlyph }) {
  switch (glyph) {
    case 'code':
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="m8 7-5 5 5 5M16 7l5 5-5 5" />
        </svg>
      )
    case 'pdf':
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
          <path d="M14 3v5h5" />
          <path d="M9 15h1.5a1.5 1.5 0 0 0 0-3H9v5" />
        </svg>
      )
    case 'doc':
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
          <path d="M14 3v5h5M9 13h6M9 17h4" />
        </svg>
      )
    case 'table':
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="M3 10h18M3 15h18M9 4v16" />
        </svg>
      )
    case 'video':
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <rect x="3" y="5" width="18" height="14" rx="2" />
          <path d="m10 9 5 3-5 3z" />
        </svg>
      )
    case 'audio':
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M9 18V5l11-2v13" />
          <circle cx="6" cy="18" r="3" />
          <circle cx="17" cy="16" r="3" />
        </svg>
      )
    case 'file':
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
          <path d="M14 3v5h5" />
        </svg>
      )
  }
}

function FolderActionIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    </svg>
  )
}

function NewTabActionIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M14 4h6v6M20 4l-9 9M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4" />
    </svg>
  )
}

// A window with a column on its right: the file opens in the panel.
function PanelActionIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M14 4v16" />
    </svg>
  )
}

export interface ResolvedFileCard {
  relativePath: string
  state: 'ready' | 'missing'
  size?: number
}

// A video or audio file of the reply folder in the browser's own player, streamed from the raw view by byte ranges. Built
// from spans (plus <video>, <audio> and <a>, all phrasing content) so an embed can stand inside its paragraph. It never plays
// by itself: only metadata loads (first frame, duration), with no autoplay or loop, so sound comes only after the person
// presses play. When the browser cannot play the file, the player gives way to a note and the Open action stays: it opens the panel, or
// the browser when the file cannot be played here.
export function MediaCard({
  relativePath,
  size,
  label,
  folder,
}: {
  relativePath: string
  size?: number
  label?: string
  folder: ReplyFolderContext
}) {
  const openFile = useOpenFile()
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const media = replyMediaKind(relativePath)
  const src = folder.rawURL?.(relativePath)
  if (!media || !src) return null
  const name = nameOf(relativePath)
  const appearance = fileCardAppearance(relativePath)
  const copy = t.folders.fileCards
  const kindLabel = copy.kinds[appearance.kind]
  const failed = failedSrc === src
  const openInPanel = failed ? undefined : panelClick(openFile, folder, relativePath)
  const subline = failed ? copy.media.cannotPlay : size !== undefined ? `${kindLabel} · ${formatFileCardSize(size)}` : kindLabel
  const playerProps = {
    // iPhone Safari ignores preload and leaves a video black until it plays; a media fragment makes it draw the first frame.
    src: media === 'video' ? `${src}#t=0.001` : src,
    controls: true,
    preload: 'metadata',
    'aria-label': label || name,
    onError: () => setFailedSrc(src),
  } as const

  return (
    <span
      className="md-media-card"
      data-md-media-card={relativePath}
      data-md-media-kind={media}
      data-md-media-state={failed ? 'error' : 'ready'}
      title={relativePath}
    >
      {media === 'video' && !failed && <video {...playerProps} playsInline className="md-media-video" />}
      <span className="md-media-bar">
        {(media === 'audio' || failed) && (
          <span className="md-file-card-icon" style={{ backgroundColor: appearance.color }} aria-hidden="true">
            <FileCardGlyphIcon glyph={appearance.glyph} />
          </span>
        )}
        <span className="md-file-card-meta">
          <span className="md-file-card-name">{name}</span>
          <span className="md-file-card-sub">{subline}</span>
        </span>
        <a
          href={src}
          target="_blank"
          rel="noopener noreferrer"
          className="md-media-open"
          aria-label={openInPanel ? copy.media.previewLabel(name) : copy.media.openLabel(name)}
          data-md-media-open={relativePath}
          onClick={openInPanel}
        >
          {openInPanel ? <PanelActionIcon /> : <NewTabActionIcon />}
          <span>{copy.media.open}</span>
        </a>
      </span>
      {media === 'audio' && !failed && <audio {...playerProps} className="md-media-audio" />}
    </span>
  )
}

// The gray card of a file the reply names that is no longer in the folder. Spans only, so it can also stand in a paragraph.
export function MissingFileCard({ relativePath }: { relativePath: string }) {
  const appearance = fileCardAppearance(relativePath)
  return (
    <span
      className="md-file-card"
      data-md-file-card={relativePath}
      data-md-file-card-state="missing"
      data-md-file-card-kind={appearance.kind}
      title={relativePath}
    >
      <span className="md-file-card-icon" aria-hidden="true">
        <FileCardGlyphIcon glyph={appearance.glyph} />
      </span>
      <span className="md-file-card-meta">
        <span className="md-file-card-name">{nameOf(relativePath)}</span>
        <span className="md-file-card-sub">{t.folders.fileCards.missing}</span>
      </span>
    </span>
  )
}

export function FileCard({
  card,
  folder,
}: {
  card: ResolvedFileCard
  folder: ReplyFolderContext
}) {
  const inRouter = useInRouterContext()
  const openFile = useOpenFile()
  const drawing = useDrawingLink(folder.rawURL?.(card.relativePath))
  const [focused, setFocused] = useState(false)
  const name = nameOf(card.relativePath)
  const appearance = fileCardAppearance(card.relativePath)
  const copy = t.folders.fileCards

  if (card.state === 'missing') return <MissingFileCard relativePath={card.relativePath} />
  if (replyMediaKind(card.relativePath)) return <MediaCard relativePath={card.relativePath} size={card.size} folder={folder} />

  const rawHref = folder.rawURL?.(card.relativePath)
  if (!rawHref) return null
  const folderHref = folder.folderLink?.(card.relativePath)
  const kindLabel = copy.kinds[appearance.kind]
  const subline = card.size !== undefined ? `${kindLabel} · ${formatFileCardSize(card.size)}` : kindLabel

  const openInPanel = drawing?.onClick ?? panelClick(openFile, folder, card.relativePath)

  const onBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setFocused(false)
    }
  }

  return (
    <div
      className="md-file-card"
      data-md-file-card={card.relativePath}
      data-md-file-card-state="ready"
      data-md-file-card-kind={appearance.kind}
      data-focused={focused ? 'true' : undefined}
      onFocus={() => setFocused(true)}
      onBlur={onBlur}
    >
      <a
        href={drawing?.href ?? rawHref}
        target="_blank"
        rel="noopener noreferrer"
        className="md-file-card-main"
        aria-label={openInPanel ? copy.previewLabel(name, subline) : copy.openLabel(name, subline)}
        title={card.relativePath}
        onClick={openInPanel}
      >
        <span className="md-file-card-icon" style={{ backgroundColor: appearance.color }} aria-hidden="true">
          <FileCardGlyphIcon glyph={appearance.glyph} />
        </span>
        <span className="md-file-card-meta">
          <span className="md-file-card-name">{name}</span>
          <span className="md-file-card-sub">{subline}</span>
        </span>
      </a>
      <div className="md-file-card-actions" data-md-file-card-actions={focused ? 'visible' : 'hover'}>
        {folderHref && (
          <Tooltip>
            <TooltipTrigger asChild>
              {inRouter ? (
                <RouterLink
                  to={folderHref}
                  className="md-file-card-action"
                  aria-label={copy.showInFolder}
                  data-md-file-card-folder={card.relativePath}
                >
                  <FolderActionIcon />
                </RouterLink>
              ) : (
                <a
                  href={folderHref}
                  className="md-file-card-action"
                  aria-label={copy.showInFolder}
                  data-md-file-card-folder={card.relativePath}
                >
                  <FolderActionIcon />
                </a>
              )}
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={6}>
              {copy.showInFolder}
            </TooltipContent>
          </Tooltip>
        )}
        <Tooltip>
          <TooltipTrigger asChild>
            <a
              href={drawing?.href ?? rawHref}
              target="_blank"
              rel="noopener noreferrer"
              className="md-file-card-action"
              aria-label={copy.openInNewTab}
              data-md-file-card-open={card.relativePath}
            >
              <NewTabActionIcon />
            </a>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6}>
            {copy.openInNewTab}
          </TooltipContent>
        </Tooltip>
      </div>
    </div>
  )
}

export function FileCardList({
  cards,
  folder,
  inline = false,
}: {
  cards: readonly ResolvedFileCard[]
  folder: ReplyFolderContext
  inline?: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  if (cards.length === 0) return null

  const hiddenCount = expanded ? 0 : Math.max(0, cards.length - MAX_VISIBLE_FILE_CARDS)
  const visible = hiddenCount > 0 ? cards.slice(0, MAX_VISIBLE_FILE_CARDS) : cards

  return (
    <TooltipProvider delayDuration={0}>
      <div className="md-file-cards-wrap" data-md-file-cards-strip="" data-inline={inline ? '' : undefined}>
        <div className="md-file-cards">
          {visible.map((card) => (
            <FileCard key={card.relativePath} card={card} folder={folder} />
          ))}
        </div>
        {hiddenCount > 0 && (
          <button
            type="button"
            className="md-file-cards-more"
            aria-expanded={false}
            onClick={() => setExpanded(true)}
          >
            {t.folders.fileCards.more(hiddenCount)}
          </button>
        )}
      </div>
    </TooltipProvider>
  )
}

export function LocalFileCardStrip({
  candidates,
  folder,
  streaming,
  store,
  inline = false,
}: {
  candidates: readonly FileCardCandidate[]
  folder: ReplyFolderContext | undefined
  streaming: boolean
  store: LocalProbeStore | null
  inline?: boolean
}) {
  // A bare name's shorter reading is probed beside it and stands in when the whole name is not a file.
  const entries = candidates.flatMap((item) => (item.shorter ? [item, item.shorter] : [item]))
  const statuses = useLocalEntryStatuses(folder, entries, streaming, store)
  if (!folder || streaming || candidates.length === 0) return null

  const resolved: ResolvedFileCard[] = []
  let next = 0
  candidates.forEach((whole) => {
    let item: Omit<FileCardCandidate, 'shorter'> = whole
    let status: (typeof statuses)[number] | undefined = statuses[next++]
    const shorterStatus = whole.shorter ? statuses[next++] : undefined
    if (!status || status === 'loading') return
    if (whole.shorter && status.kind !== 'file' && status.kind !== 'dir' && status.kind !== 'too-large') {
      item = whole.shorter
      status = shorterStatus
      if (!status || status === 'loading') return
    }
    // A bare name gives way to the card of a mention naming the same file by its path: one card per file.
    if (cardGivesWay(folder, item, status)) return
    const at = status.kind === 'file' ? (status.at ?? item.relativePath) : item.relativePath
    if (resolved.some((card) => card.relativePath === at)) return
    if (status.kind === 'file' && folder.rawURL) {
      resolved.push({ relativePath: at, state: 'ready', size: status.size })
    } else if (status.kind === 'missing' && item.certain) {
      resolved.push({ relativePath: at, state: 'missing' })
    }
  })

  return <FileCardList cards={resolved} folder={folder} inline={inline} />
}
