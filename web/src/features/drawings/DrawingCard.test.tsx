import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Schemas } from '@/api/client'
import { t } from '@/i18n'
import { resetThemeForTest, setThemeMode } from '@/theme/store'
import { DrawingCard } from './DrawingCard'

const text = t.agentDrawings.card
const id = '00000000-0000-7000-8000-00000d000001'
const href = `/drawings/${id}`
const drawing = (more: Partial<Schemas['Drawing']> = {}): Schemas['Drawing'] => ({
  id,
  projectId: 'p',
  name: 'Sign-in flow',
  path: 'drawings/Sign-in flow.excalidraw',
  createdAt: '2026-12-29T08:00:00Z',
  updatedAt: '2026-12-29T08:00:00Z',
  updatedBy: { kind: 'agent', agentId: 'a', agentName: 'web' },
  elementCount: 3,
  readable: true,
  progress: false,
  ...more,
})
const picture = () => document.querySelector('img')

afterEach(() => resetThemeForTest())

describe('a drawing in a reply', () => {
  it('is the picture of now with its name now, and one link', () => {
    const onClick = vi.fn((event: React.MouseEvent) => event.preventDefault())
    render(<DrawingCard name="Old name" drawing={drawing()} href={href} onClick={onClick} />)
    const link = screen.getByRole('link', { name: text.open('Sign-in flow') })
    expect(link).toHaveAttribute('href', href)
    expect(link).toHaveTextContent(/^Sign-in flow$/)
    expect(picture()!.getAttribute('src')).toMatch(new RegExp(`/drawings/${id}/picture\\.svg\\?theme=light&at=2026-12-29T08%3A00%3A00Z$`))
    fireEvent.click(link)
    expect(onClick).toHaveBeenCalledOnce()
  })

  it('takes the next picture into the same place when the drawing changes', () => {
    const view = render(<DrawingCard name="" drawing={drawing()} href={href} />)
    const before = picture()
    view.rerender(<DrawingCard name="" drawing={drawing({ updatedAt: '2026-12-29T08:00:05Z' })} href={href} />)
    expect(picture()).toBe(before)
    expect(before!.getAttribute('src')).toContain('at=2026-12-29T08%3A00%3A05Z')
  })

  it('is dark in dark', () => {
    setThemeMode('dark')
    render(<DrawingCard name="" drawing={drawing()} href={href} />)
    expect(picture()!.getAttribute('src')).toContain('theme=dark')
  })

  it('says it when the picture does not load, still opens, and asks again after the next change', () => {
    const view = render(<DrawingCard name="" drawing={drawing()} href={href} />)
    fireEvent.error(picture()!)
    expect(screen.getByText(text.failed)).toBeInTheDocument()
    expect(screen.getByRole('link')).toHaveAttribute('href', href)
    view.rerender(<DrawingCard name="" drawing={drawing({ updatedAt: '2026-12-29T08:00:05Z' })} href={href} />)
    expect(picture()).not.toBeNull()
  })

  it('that is empty says so instead of an empty picture', () => {
    render(<DrawingCard name="" drawing={drawing({ elementCount: 0 })} href={href} />)
    expect(screen.getByText(text.empty)).toBeInTheDocument()
    expect(picture()).toBeNull()
  })

  it('that is gone keeps its name and leads nowhere', () => {
    render(<DrawingCard name="Sign-in flow" drawing={null} href={href} />)
    expect(screen.getByText('Sign-in flow')).toBeInTheDocument()
    expect(screen.getByText(text.gone)).toBeInTheDocument()
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('whose file cannot be read says so, asks for no picture, and opens', () => {
    render(<DrawingCard name="" drawing={drawing({ readable: false })} href={href} />)
    expect(screen.getByText(text.unreadable)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: text.open('Sign-in flow') })).toHaveAttribute('href', href)
    expect(picture()).toBeNull()
  })

  it('shows its name while the list of drawings is on its way', () => {
    render(<DrawingCard name="Sign-in flow" drawing={undefined} href={href} />)
    expect(screen.getByRole('link')).toHaveTextContent('Sign-in flow')
    expect(screen.queryByText(text.gone)).toBeNull()
  })
})
