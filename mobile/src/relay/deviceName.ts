// Formats deviceName sent to POST /v1/app/open/{hostId}:
// "<model> · Loop Now app", sanitized to the relay's host-name rules:
// 1-64 Unicode code points after trimming, with no control characters,
// line/paragraph separators, or bidirectional formatting controls.

const APP_SUFFIX = ' · Loop Now app'
const FALLBACK_NAME = 'Loop Now app'
const MAX_CODE_POINTS = 64

function isForbiddenCodePoint(cp: number): boolean {
  if (cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f)) return true
  if (cp === 0x2028 || cp === 0x2029) return true
  if ((cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069)) return true
  return false
}

export function sanitizeDeviceSegment(raw: string | null | undefined): string {
  if (!raw) return ''
  let out = ''
  for (const ch of raw) {
    const cp = ch.codePointAt(0)
    if (cp !== undefined && isForbiddenCodePoint(cp)) {
      out += ' '
    } else {
      out += ch
    }
  }
  return out.replace(/\s+/g, ' ').trim()
}

export function formatDeviceName(modelName: string | null | undefined): string {
  const cleaned = sanitizeDeviceSegment(modelName)
  if (!cleaned) return FALLBACK_NAME

  const suffixLength = Array.from(APP_SUFFIX).length
  const maxModelLength = MAX_CODE_POINTS - suffixLength
  const truncatedModel = Array.from(cleaned).slice(0, maxModelLength).join('').trim()
  if (!truncatedModel) return FALLBACK_NAME
  return `${truncatedModel}${APP_SUFFIX}`
}
