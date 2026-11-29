import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentAddress } from './AgentAddress'

const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
const setClipboard = (value: unknown) => Object.defineProperty(navigator, 'clipboard', { configurable: true, value })

describe('AgentAddress', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard)
    else Reflect.deleteProperty(navigator, 'clipboard')
  })

  it('shows Copied for 1500 ms after clicking copy, then resets', async () => {
    const writeText = vi.fn(() => Promise.resolve())
    setClipboard({ writeText })

    render(<AgentAddress address="test-org/test-project/Agent A" />)
    const button = screen.getByRole('button', { name: 'Copy address' })
    expect(button).toHaveAttribute('title', 'Copy')

    await act(async () => {
      fireEvent.click(button)
    })

    expect(writeText).toHaveBeenCalledWith('test-org/test-project/Agent A')
    expect(button).toHaveAttribute('title', 'Copied')
    expect(screen.getByRole('status')).toHaveTextContent('Copied')

    act(() => vi.advanceTimersByTime(1499))
    expect(button).toHaveAttribute('title', 'Copied')

    act(() => vi.advanceTimersByTime(1))
    expect(button).toHaveAttribute('title', 'Copy')
    expect(screen.getByRole('status')).toHaveTextContent('')
  })

  it('clears the reset timer when unmounted right after copying', async () => {
    setClipboard({ writeText: vi.fn(() => Promise.resolve()) })

    const { unmount } = render(<AgentAddress address="test-org/test-project/Agent A" />)
    const button = screen.getByRole('button', { name: 'Copy address' })

    await act(async () => {
      fireEvent.click(button)
    })
    expect(button).toHaveAttribute('title', 'Copied')

    unmount()
    expect(vi.getTimerCount()).toBe(0)
    expect(() => {
      act(() => vi.advanceTimersByTime(2000))
    }).not.toThrow()
  })

  it('does not schedule a timer if clipboard write finishes after unmount', async () => {
    let finishWrite!: () => void
    setClipboard({
      writeText: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            finishWrite = resolve
          }),
      ),
    })

    const { unmount } = render(<AgentAddress address="test-org/test-project/Agent A" />)
    fireEvent.click(screen.getByRole('button', { name: 'Copy address' }))
    unmount()

    await act(async () => {
      finishWrite()
    })

    expect(vi.getTimerCount()).toBe(0)
    act(() => vi.advanceTimersByTime(2000))
  })
})
