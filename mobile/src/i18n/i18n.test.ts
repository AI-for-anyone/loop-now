import { enUS } from './en-US'
import { zhCN } from './zh-CN'
import { formatLastSeen, getMessages, resolveLocale } from './index'

const CJK_RE = /[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uff00-\uffef]/

function collectStrings(value: unknown, path = ''): Array<{ path: string; text: string }> {
  if (typeof value === 'string') return [{ path, text: value }]
  if (typeof value === 'function') {
    const fn = value as (arg: unknown) => unknown
    const sample = fn(typeof path === 'string' && path.includes('Ago') ? 5 : 'sample')
    return typeof sample === 'string' ? [{ path, text: sample }] : []
  }
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, child]) => collectStrings(child, path ? `${path}.${key}` : key))
  }
  return []
}

describe('i18n', () => {
  it('resolves Chinese locales to zh-CN and everything else to en-US', () => {
    expect(resolveLocale([{ languageCode: 'zh', languageTag: 'zh-Hans-CN' }])).toBe('zh-CN')
    expect(resolveLocale([{ languageTag: 'zh-TW' }])).toBe('zh-CN')
    expect(resolveLocale([{ languageCode: 'en', languageTag: 'en-US' }])).toBe('en-US')
    expect(resolveLocale([{ languageCode: 'ja', languageTag: 'ja-JP' }])).toBe('en-US')
    expect(resolveLocale([])).toBe('en-US')
  })

  it('keeps the English table free of CJK characters', () => {
    const entries = collectStrings(enUS)
    expect(entries.length).toBeGreaterThan(20)
    for (const entry of entries) {
      expect(CJK_RE.test(entry.text)).toBe(false)
    }
  })

  it('has matching structure between en-US and zh-CN', () => {
    const enPaths = collectStrings(enUS).map((e) => e.path).sort()
    const zhPaths = collectStrings(zhCN).map((e) => e.path).sort()
    expect(zhPaths).toEqual(enPaths)
  })

  it('formats last seen times cleanly', () => {
    const now = Date.parse('2026-11-30T12:00:00.000Z')
    const en = getMessages('en-US')
    expect(formatLastSeen(null, en, now)).toBe('Not connected yet')
    expect(formatLastSeen('2026-11-30T11:59:45.000Z', en, now)).toBe('Last seen just now')
    expect(formatLastSeen('2026-11-30T11:45:00.000Z', en, now)).toBe('Last seen 15m ago')
    expect(formatLastSeen('2026-11-30T09:00:00.000Z', en, now)).toBe('Last seen 3h ago')
    expect(formatLastSeen('2026-11-28T12:00:00.000Z', en, now)).toBe('Last seen 2d ago')
  })
})
