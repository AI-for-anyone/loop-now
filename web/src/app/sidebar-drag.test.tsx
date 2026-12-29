import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { dragHandleProps, useSidebarDrag } from './sidebar-drag'

afterEach(cleanup)

function List({ onDrop, onOpen }: { onDrop: () => void; onOpen: (name: string) => void }) {
  const scroller = useRef<HTMLDivElement>(null)
  const { drag, start } = useSidebarDrag(scroller, onDrop)
  return (
    <div ref={scroller}>
      <ul data-dragging={drag ? 'true' : undefined}>
        {['designer', 'writer'].map((name, index) => (
          <li key={name} data-reorder-item>
            <button type="button" className="sr-only">{`More about ${name}`}</button>
            <a href={`#${name}`} onClick={() => onOpen(name)} {...dragHandleProps(true, (event) => start(event, 'agents', index))}>
              {name}
            </a>
          </li>
        ))}
      </ul>
    </div>
  )
}

const pointer = { pointerId: 1, pointerType: 'mouse', button: 0 }
const nextTick = () => new Promise((resolve) => window.setTimeout(resolve, 5))

describe('dragging a row of the left side', () => {
  it('Escape cancels the drag, and letting go afterwards opens nothing', async () => {
    const onDrop = vi.fn()
    const onOpen = vi.fn()
    render(<List onDrop={onDrop} onOpen={onOpen} />)
    const row = screen.getByRole('link', { name: 'designer' })

    fireEvent.pointerDown(row, { ...pointer, clientX: 10, clientY: 10 })
    fireEvent.pointerMove(window, { ...pointer, clientX: 10, clientY: 40 })
    expect(screen.getByRole('list')).toHaveAttribute('data-dragging', 'true')
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.getByRole('list')).not.toHaveAttribute('data-dragging')

    // The button is still down; the person lets go a while later, over the row the press began on.
    await nextTick()
    fireEvent.pointerUp(row, { ...pointer, clientX: 10, clientY: 10 })
    fireEvent.click(row)
    expect(onOpen).not.toHaveBeenCalled()
    expect(onDrop).not.toHaveBeenCalled()

    // Only that one click is swallowed.
    await nextTick()
    fireEvent.click(row)
    expect(onOpen).toHaveBeenCalledExactlyOnceWith('designer')
  })
})
