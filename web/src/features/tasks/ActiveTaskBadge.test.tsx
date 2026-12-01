import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { activeTaskCount } from '@/api/tasks'
import { enUS } from '@/i18n/en-US'
import { ActiveTaskBadge } from './ActiveTaskBadge'

describe('in-progress task badge', () => {
  it('counts preparing, running and waiting for a reply but not blocked; the hover tip and screen readers say how many run and how many wait', () => {
    const { container } = render(<ActiveTaskBadge counts={{ preparing: 1, running: 1, waiting: 3, blocked: 1 }} />)
    const label = '5 tasks in progress (2 running, 3 waiting for a reply)'
    expect(screen.getByText(label)).toHaveClass('sr-only')
    expect(container.firstElementChild).toHaveAttribute('title', label)
    expect(screen.getByText('5')).toHaveAttribute('aria-hidden', 'true')
  })

  it('shows tasks that only wait for a reply', () => {
    const { container } = render(<ActiveTaskBadge counts={{ preparing: 0, running: 0, waiting: 2, blocked: 0 }} />)
    expect(container.firstElementChild).toHaveAttribute('title', '2 tasks in progress (2 waiting for a reply)')
    expect(screen.getByText('2')).toBeInTheDocument()
  })

  it('not shown when nothing is in progress (even with blocked tasks) or the counts are not read yet', () => {
    expect(render(<ActiveTaskBadge counts={{ preparing: 0, running: 0, waiting: 0, blocked: 2 }} />).container).toBeEmptyDOMElement()
    expect(render(<ActiveTaskBadge counts={undefined} />).container).toBeEmptyDOMElement()
  })

  it('English copy leaves out a part that is zero and uses singular and plural', () => {
    expect(enUS.shell.activeTasks(1, 1, 0)).toBe('1 task in progress (1 running)')
    expect(enUS.shell.activeTasks(2, 0, 2)).toBe('2 tasks in progress (2 waiting for a reply)')
    expect(enUS.shell.activeTasks(4, 1, 3)).toBe('4 tasks in progress (1 running, 3 waiting for a reply)')
  })
})

describe('tasks in progress', () => {
  it('are the preparing, running and waiting ones; blocked tasks are counted apart', () => {
    expect(activeTaskCount({ preparing: 2, running: 3, waiting: 4, blocked: 5 })).toBe(9)
    expect(activeTaskCount({ preparing: 0, running: 0, waiting: 0, blocked: 5 })).toBe(0)
  })
})
