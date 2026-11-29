import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { COPIED_FLAG_MS, useCopiedFlag } from './use-copied-flag'

describe('useCopiedFlag', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('starts false, turns true on flash, and resets after 1500 ms', () => {
    const { result } = renderHook(() => useCopiedFlag())

    expect(result.current[0]).toBe(false)
    expect(vi.getTimerCount()).toBe(0)

    act(() => result.current[1]())
    expect(result.current[0]).toBe(true)
    expect(vi.getTimerCount()).toBe(1)

    act(() => vi.advanceTimersByTime(COPIED_FLAG_MS - 1))
    expect(result.current[0]).toBe(true)

    act(() => vi.advanceTimersByTime(1))
    expect(result.current[0]).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('restarts the timer on a second flash', () => {
    const { result } = renderHook(() => useCopiedFlag())

    act(() => result.current[1]())
    act(() => vi.advanceTimersByTime(1000))
    expect(result.current[0]).toBe(true)

    act(() => result.current[1]())
    expect(vi.getTimerCount()).toBe(1)

    act(() => vi.advanceTimersByTime(1000))
    expect(result.current[0]).toBe(true)

    act(() => vi.advanceTimersByTime(500))
    expect(result.current[0]).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('clears the flag and pending timer when clear is called', () => {
    const { result } = renderHook(() => useCopiedFlag())

    act(() => result.current[1]())
    expect(result.current[0]).toBe(true)
    expect(vi.getTimerCount()).toBe(1)

    act(() => result.current[2]())
    expect(result.current[0]).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('clears its timer on unmount and ignores late flashes', () => {
    const { result, unmount } = renderHook(() => useCopiedFlag())

    act(() => result.current[1]())
    expect(result.current[0]).toBe(true)
    expect(vi.getTimerCount()).toBe(1)

    const flash = result.current[1]
    unmount()
    expect(vi.getTimerCount()).toBe(0)

    act(() => vi.advanceTimersByTime(2000))
    act(() => flash())
    expect(vi.getTimerCount()).toBe(0)
  })

  it('supports a custom duration', () => {
    const { result } = renderHook(() => useCopiedFlag(500))

    act(() => result.current[1]())
    act(() => vi.advanceTimersByTime(499))
    expect(result.current[0]).toBe(true)

    act(() => vi.advanceTimersByTime(1))
    expect(result.current[0]).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })
})
