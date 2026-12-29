import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { drawingPath, type Drawing } from '@/api/drawings'
import { Markdown } from '@/features/chat/Markdown'
import { t } from '@/i18n'
import { makeDrawing } from '@/test/drawings'
import { DrawingListContext } from './actions'
import { DrawingLinksContext } from './links'

const drawing = makeDrawing({ name: 'Login flow' })
const address = drawingPath(drawing.id)
// With a folder on this computer, which would otherwise take the address for a path in it.
const folder = { contentURL: (path: string) => `/api/v1/raw/${path}`, roots: ['/work'], rootsReady: true, maxBytes: 1 << 20 }

function reply(text: string, drawings: Drawing[] | undefined = [drawing], cursor = false) {
  const open = vi.fn()
  const tree = (list: Drawing[] | undefined) => (
    <DrawingListContext value={list}>
      <DrawingLinksContext value={{ idAt: () => null, open }}>
        <Markdown text={text} cursor={cursor} folder={folder} />
      </DrawingLinksContext>
    </DrawingListContext>
  )
  const view = render(tree(drawings))
  return { open, ...view, list: (next: Drawing[]) => view.rerender(tree(next)) }
}

describe('a drawing in a reply', () => {
  it('is a card that opens it beside the conversation', async () => {
    const { open } = reply(`Here it is:\n\n![Login](${address})`)
    const card = screen.getByRole('link', { name: /Login flow/ })
    expect(card).toHaveAttribute('href', address)
    await userEvent.click(card)
    expect(open).toHaveBeenCalledExactlyOnceWith(drawing.id)
  })

  it('is left to the browser with ⌘', async () => {
    const { open } = reply(`[Login](${address})`)
    const user = userEvent.setup()
    await user.keyboard('{Meta>}')
    await user.click(screen.getByRole('link', { name: /Login flow/ }))
    expect(open).not.toHaveBeenCalled()
  })

  it('stays a link inside a sentence, and opens the same way', async () => {
    const { open, container } = reply(`I changed [the login](${address}) a little.`)
    expect(container.querySelector('.md-drawing-card')).toBeNull()
    await userEvent.click(screen.getByRole('link', { name: 'the login' }))
    expect(open).toHaveBeenCalledExactlyOnceWith(drawing.id)
  })

  it('shows another picture and name after a change', () => {
    const { container, list } = reply(`![Login](${address})`)
    const before = container.querySelector('img')!.src
    list([{ ...drawing, name: 'Sign-in', updatedAt: '2026-10-12T10:00:00Z' }])
    expect(container.querySelector('img')!.src).not.toBe(before)
    expect(screen.getByText('Sign-in')).toBeInTheDocument()
  })

  it('says when it is no longer there', () => {
    reply(`![Login](${address})`, [])
    expect(screen.getByText('Login')).toBeInTheDocument()
    expect(screen.getByText(t.agentDrawings.card.gone)).toBeInTheDocument()
  })
})
