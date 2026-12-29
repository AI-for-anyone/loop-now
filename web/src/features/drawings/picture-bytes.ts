// A picture as the editor keeps it (a data: URL) and as the server does (its bytes).
export function bytesOf(dataURL: string): Uint8Array<ArrayBuffer> {
  const comma = dataURL.indexOf(',')
  const data = dataURL.slice(comma + 1)
  if (!/;base64$/i.test(dataURL.slice(0, comma))) return new TextEncoder().encode(decodeURIComponent(data))
  const text = atob(data)
  const bytes = new Uint8Array(text.length)
  for (let at = 0; at < text.length; at++) bytes[at] = text.charCodeAt(at)
  return bytes
}

export function base64Of(bytes: Uint8Array): string {
  let text = ''
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  return btoa(text)
}
