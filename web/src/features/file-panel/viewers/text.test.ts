import { describe, expect, it } from 'vitest'
import { fileText } from './text'

const bytes = (...values: number[]) => new Uint8Array(values).buffer

describe('fileText', () => {
  it('reads UTF-8 without its byte order mark and with one kind of line ending', () => {
    expect(fileText(bytes(0xef, 0xbb, 0xbf, 0x61, 0x0d, 0x0a, 0xc3, 0xa9))).toBe('a\né')
  })

  it('reads GB18030 when the bytes are not UTF-8, as Excel in China writes a CSV', () => {
    expect(fileText(bytes(0xd0, 0xd5, 0xc3, 0xfb, 0x2c, 0x31, 0x0d, 0x0a, 0x32))).toBe('姓名,1\n2') // check-english: zh (a Chinese CSV header in GB18030)
  })

  it('is null for bytes that are no text', () => {
    expect(fileText(bytes(0x89, 0x50, 0x4e, 0x47, 0x00, 0x01))).toBeNull()
    expect(fileText(bytes(0x61, 0xff, 0xff, 0x62))).toBeNull()
  })

  it('reads an empty file as empty text', () => {
    expect(fileText(new ArrayBuffer(0))).toBe('')
  })
})
