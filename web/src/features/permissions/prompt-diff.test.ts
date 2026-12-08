import { describe, expect, it } from 'vitest'
import { promptDiff } from './prompt-diff'

describe('promptDiff', () => {
  it('keeps the shared lines and marks what was removed and added', () => {
    expect(promptDiff('…Check the tests.\nWrite in US English.\n', '…Check the tests.\nWrite in UK English.\n')).toEqual([
      { kind: 'same', text: '…Check the tests.' },
      { kind: 'removed', text: 'Write in US English.' },
      { kind: 'added', text: 'Write in UK English.' },
      { kind: 'same', text: '' },
    ])
  })

  it('shows lines only added or only removed', () => {
    expect(promptDiff('a\nc', 'a\nb\nc')).toEqual([
      { kind: 'same', text: 'a' },
      { kind: 'added', text: 'b' },
      { kind: 'same', text: 'c' },
    ])
    expect(promptDiff('a\nb\nc', 'a\nc')).toEqual([
      { kind: 'same', text: 'a' },
      { kind: 'removed', text: 'b' },
      { kind: 'same', text: 'c' },
    ])
  })
})
