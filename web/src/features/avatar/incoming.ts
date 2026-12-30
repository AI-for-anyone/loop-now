// What a paste or a drop brings: a picture itself, or the address of one.
export type Incoming = { file: File } | { address: string }

export const isDataPicture = (text: string) => /^data:image\//i.test(text)

// The address in what the person typed or pasted, as a browser writes it (a site's name in ASCII); null when it is none. `loose` also
// takes one without https:// in front.
export function webAddress(text: string, loose = false): string | null {
  const trimmed = text.trim()
  if (!trimmed || /\s/.test(trimmed)) return null
  const full = /^https?:\/\//i.test(trimmed) ? trimmed : loose && /^[^/:]+\.[^/:.]{2,}(:\d+)?(\/|$)/.test(trimmed) ? `https://${trimmed}` : null
  if (!full) return null
  try {
    return new URL(full).href
  } catch {
    return null
  }
}

const address = (text: string) => (isDataPicture(text.trim()) ? text.trim() : webAddress(text))

function pictureIn(html: string): string | null {
  const src = html ? new DOMParser().parseFromString(html, 'text/html').querySelector('img[src]')?.getAttribute('src') : null
  // Copied HTML may write an address without its scheme.
  return src ? address(src.startsWith('//') ? `https:${src}` : src) : null
}

const isPicture = (file: File) => file.type.startsWith('image/') || (!file.type && /\.(png|jpe?g|gif|webp|bmp|ico|avif|svg|heic)$/i.test(file.name))

// A picture comes before an address, the address of the picture before the one it links to. A file that is no picture is taken too: reading
// it says so. Null when there is nothing for an avatar.
export function incoming(data: DataTransfer): Incoming | null {
  const files = Array.from(data.files)
  const file = files.find(isPicture)
  if (file) return { file }
  const lines = data.getData('text/uri-list').split(/\r?\n/).filter((line) => line && !line.startsWith('#'))
  const found = pictureIn(data.getData('text/html')) ?? [data.getData('text/plain'), ...lines].map(address).find(Boolean)
  if (found) return { address: found }
  return files[0] ? { file: files[0] } : null
}

// The picture in a data: address.
export function dataPicture(text: string): Blob | null {
  const parts = /^data:(image\/[\w.+-]+)((?:;[^,;]*)*),([\s\S]*)$/i.exec(text.trim())
  if (!parts) return null
  const [, type, options, body] = parts
  try {
    if (!/;base64$/i.test(options)) return new Blob([decodeURIComponent(body)], { type })
    return new Blob([Uint8Array.from(atob(decodeURIComponent(body)), (char) => char.charCodeAt(0))], { type })
  } catch {
    return null
  }
}
