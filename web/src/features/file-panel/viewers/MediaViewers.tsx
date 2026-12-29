import { useEffect, useState } from 'react'
import { mimeTypeForImagePath } from '@/features/chat/local-images'
import { Pending } from '@/features/folders/FolderContent'
import { blobToImageUrl } from '@/features/images/blob-url'
import { t } from '@/i18n'
import type { PanelFile } from '../types'
import { ViewerNote } from './ViewerNote'

// A picture as large as the panel allows, with a checkered ground behind what is see-through in it. From the bytes, not the URL: a picture
// whose URL stays the same is not loaded again.
export function ImageViewer({ file, bytes }: { file: PanelFile; bytes: ArrayBuffer }) {
  const [url, setUrl] = useState<string | null>(null)
  const [broken, setBroken] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    let revoke = () => {}
    void blobToImageUrl(new Blob([bytes], { type: mimeTypeForImagePath(file.path) ?? '' })).then((image) => {
      if (!active) return image.revoke()
      revoke = image.revoke
      setUrl(image.url)
    })
    return () => {
      active = false
      revoke()
    }
  }, [bytes, file.path])

  if (url === null) return <Pending />
  if (broken === url) return <ViewerNote>{t.fileViewers.image.broken}</ViewerNote>
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-6">
      <img src={url} alt={file.name} onError={() => setBroken(url)} className="max-h-full max-w-full rounded-stamp bg-[repeating-conic-gradient(var(--surface-subtle)_0_25%,var(--surface-control)_0_50%)] bg-[length:16px_16px] shadow-surface" />
    </div>
  )
}

// Video and audio in the browser's own player, streamed from the raw view. It never plays by itself: sound comes only after the person
// presses play.
export function MediaViewer({ file, kind }: { file: PanelFile; kind: 'video' | 'audio' }) {
  const [failed, setFailed] = useState(false)
  if (failed) return <ViewerNote>{t.fileViewers.media.broken}</ViewerNote>
  const player = { controls: true, preload: 'metadata', 'aria-label': file.name, onError: () => setFailed(true) } as const
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center bg-surface-subtle p-4">
      {kind === 'video' ? (
        // iPhone Safari ignores preload and leaves a video black until it plays; a media fragment makes it draw the first frame.
        <video {...player} src={`${file.rawURL}#t=0.001`} playsInline className="max-h-full max-w-full rounded-stamp bg-black" />
      ) : (
        <audio {...player} src={file.rawURL} className="w-full max-w-[560px]" />
      )}
    </div>
  )
}
