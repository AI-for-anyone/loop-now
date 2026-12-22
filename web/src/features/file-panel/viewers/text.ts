import { decodeText } from '@/features/folders/folder-source'

// The text of a file: UTF-8, or GB18030 when the bytes are not valid UTF-8 (Excel in China writes a CSV so); without a byte order mark
// and with LF line endings. null when it is not text.
export function fileText(bytes: ArrayBuffer): string | null {
  const plain = decodeText(bytes)
  if (plain) return plain.text
  if (new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 8192)).includes(0)) return null
  try {
    return new TextDecoder('gb18030', { fatal: true }).decode(bytes).replace(/\r\n/g, '\n')
  } catch {
    return null
  }
}
