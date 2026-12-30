import { describe, expect, it } from 'vitest'
import { dataPicture, incoming, webAddress } from './incoming'

const bring = (texts: Record<string, string>, files: File[] = []) => ({ files, getData: (type: string) => texts[type] ?? '' }) as unknown as DataTransfer
const png = new File(['x'], 'a.png', { type: 'image/png' })

describe('what a paste or a drop brings', () => {
  it('a picture comes before everything else', () => {
    expect(incoming(bring({ 'text/plain': 'https://example.com/b.png' }, [new File(['x'], 'notes.txt', { type: 'text/plain' }), png]))).toEqual({ file: png })
  })

  it("a picture dragged off a page: its own address, not the one it links to", () => {
    expect(incoming(bring({ 'text/uri-list': 'https://example.com/page', 'text/html': '<a href="/page"><img src="https://example.com/logo.svg?a=1&amp;b=2"></a>' }))).toEqual({ address: 'https://example.com/logo.svg?a=1&b=2' })
    expect(incoming(bring({ 'text/html': '<img src="//example.com/a.png">' }))).toEqual({ address: 'https://example.com/a.png' })
    expect(incoming(bring({ 'text/uri-list': '# a comment\r\nhttps://example.com/a.png\r\n' }))).toEqual({ address: 'https://example.com/a.png' })
  })

  it('takes a pasted address, also a data: one, and leaves other text alone', () => {
    expect(incoming(bring({ 'text/plain': '  https://example.com/a.png\n' }))).toEqual({ address: 'https://example.com/a.png' })
    expect(incoming(bring({ 'text/plain': 'data:image/png;base64,AAAA' }))).toEqual({ address: 'data:image/png;base64,AAAA' })
    expect(incoming(bring({ 'text/plain': 'see https://example.com/a.png please' }))).toBeNull()
    expect(incoming(bring({ 'text/plain': 'javascript:alert(1)' }))).toBeNull()
  })

  it('a file that is no picture is taken when there is nothing else, so that something says so', () => {
    const notes = new File(['x'], 'notes.txt', { type: 'text/plain' })
    expect(incoming(bring({}, [notes]))).toEqual({ file: notes })
  })
})

describe('an address', () => {
  it('is written as a browser writes it, with the name of the site in ASCII', () => {
    expect(webAddress('https://例子.中国/图.png')).toBe('https://xn--fsqu00a.xn--fiqs8s/%E5%9B%BE.png') // check-english: zh (a site's name that is not ASCII)
  })

  it('needs its scheme when pasted, not when typed', () => {
    expect(webAddress('example.com/a.png')).toBeNull()
    expect(webAddress('example.com/a.png', true)).toBe('https://example.com/a.png')
    expect(webAddress('hello', true)).toBeNull()
    expect(webAddress('ftp://example.com/a.png', true)).toBeNull()
  })
})

describe('a data: address', () => {
  it('holds its picture as base64 or as text', async () => {
    const base64 = dataPicture('data:image/png;base64,aGVsbG8=')
    expect([base64?.type, base64?.size]).toEqual(['image/png', 5])
    expect(await dataPicture('data:image/svg+xml;charset=utf-8,%3Csvg%2F%3E')?.text()).toBe('<svg/>')
  })

  it('is refused when it is broken or no picture', () => {
    expect(dataPicture('data:image/png;base64,***')).toBeNull()
    expect(dataPicture('data:text/html,<p>')).toBeNull()
  })
})
