import { describe, expect, it } from 'vitest'
import { terminalAttachUrl } from './terminal'

describe('terminalAttachUrl', () => {
  it('resolves the API base against the page and switches to ws or wss', () => {
    expect(terminalAttachUrl('abc', '/api/v1', 'https://k3v9.loop-now.app/terminal')).toBe('wss://k3v9.loop-now.app/api/v1/terminals/abc/attach')
    expect(terminalAttachUrl('abc', '/api/v1/', 'http://127.0.0.1:53157/terminal')).toBe('ws://127.0.0.1:53157/api/v1/terminals/abc/attach')
    expect(terminalAttachUrl('abc', 'http://127.0.0.1:8780/api/v1', 'http://localhost:5173/')).toBe('ws://127.0.0.1:8780/api/v1/terminals/abc/attach')
  })
})
