import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { later } from './later'

function place(useCode: ReturnType<typeof later<{ word: string }>>) {
  return function Place() {
    const code = useCode()
    return <p>{code === 'failed' ? 'cannot be had' : (code?.word ?? 'not yet')}</p>
  }
}

describe('later', () => {
  it('loads with the first use, once, and is there at once for whoever comes after', async () => {
    const load = vi.fn(async () => ({ word: 'here' }))
    const Place = place(later(load))
    expect(load).not.toHaveBeenCalled()

    const first = render(
      <>
        <Place />
        <Place />
      </>,
    )
    expect(screen.getAllByText('not yet')).toHaveLength(2)
    expect(await screen.findAllByText('here')).toHaveLength(2)
    first.unmount()

    render(<Place />)
    expect(screen.getByText('here')).toBeInTheDocument()
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('says that it cannot be had, instead of taking the page down', async () => {
    const Place = place(later<{ word: string }>(async () => Promise.reject(new Error('gone after an update'))))
    render(<Place />)
    expect(await screen.findByText('cannot be had')).toBeInTheDocument()
  })
})
