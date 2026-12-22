import { describe, expect, it } from 'vitest'
import { newest } from './newest'

describe('newest', () => {
  it('handles one value at a time, and of those that came meanwhile only the last', async () => {
    const seen: string[] = []
    const done: (() => void)[] = []
    const handle = newest((value: string) => {
      seen.push(value)
      return new Promise<void>((resolve) => done.push(resolve))
    })
    handle('a')
    handle('b')
    handle('c')
    expect(seen).toEqual(['a'])
    done[0]!()
    await Promise.resolve()
    await Promise.resolve()
    expect(seen).toEqual(['a', 'c'])
    done[1]!()
    await Promise.resolve()
    await Promise.resolve()
    handle('d')
    expect(seen).toEqual(['a', 'c', 'd'])
  })

  it('does not handle the value again that it has just handled', async () => {
    let count = 0
    const handle = newest(async () => void count++)
    handle('a')
    await Promise.resolve()
    await Promise.resolve()
    handle('a')
    expect(count).toBe(1)
  })
})
