import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, useLocation } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import type { ViewerProps } from '../types'
import { testFolder } from '@/test/file-panel'
import { FileBody } from '.'

function Address() {
  return <output data-testid="hash">{useLocation().hash}</output>
}
const view = (props: ViewerProps) => (
  <MemoryRouter>
    <FileBody {...props} />
    <Address />
  </MemoryRouter>
)

describe('a Markdown file', () => {
  it('is laid out, or shown as its source', async () => {
    const { file } = testFolder({ 'plan.md': '# Plan\n\n| a | b |\n|---|---|\n| 1 | 2 |\n' })
    const { rerender, container } = render(view({ file: file('plan.md'), revision: '1', mode: 'preview' }))
    expect(await screen.findByRole('heading', { name: 'Plan' })).toBeInTheDocument()
    expect(within(screen.getByRole('table')).getByRole('columnheader', { name: 'a' })).toBeInTheDocument()

    rerender(view({ file: file('plan.md'), revision: '1', mode: 'source' }))
    expect(screen.queryByRole('heading')).toBeNull()
    expect(container.querySelector('.code-view code')!.textContent).toBe('# Plan\n\n| a | b |\n|---|---|\n| 1 | 2 |\n')
  })

  it('finds links and pictures from its own directory', async () => {
    const { file, folder, requests } = testFolder({
      'docs/plan.md': '[next](next.md#part) ![shot](../img/shot.png) [gone](gone.md)',
      'docs/next.md': 'x',
      'img/shot.png': new Uint8Array([1, 2, 3]),
    })
    render(view({ file: file('docs/plan.md'), revision: '1', mode: 'preview' }))
    expect(await screen.findByRole('link', { name: 'next' })).toHaveAttribute('href', `${folder.rawURL!('docs/next.md')}#part`)
    expect(await screen.findByRole('img', { name: 'shot' })).toBeInTheDocument()
    expect(requests).toContain('GET content img/shot.png')
    await waitFor(() => expect(screen.getByText('gone')).toHaveAttribute('data-md-local-blocked', 'missing'))
  })

  it('leaves file names in its text alone: no links, no cards', async () => {
    const { file, requests } = testFolder({ 'plan.md': 'Edit `app.ts` and notes.md.\n\n```\napp.ts\n```\n', 'app.ts': 'x', 'notes.md': 'x' })
    const { container } = render(view({ file: file('plan.md'), revision: '1', mode: 'preview' }))
    await screen.findByText(/Edit/)
    expect(screen.queryByRole('link')).toBeNull()
    expect(container.querySelector('[data-md-file-card]')).toBeNull()
    expect(requests).toEqual(['GET raw plan.md'])
  })

  it('goes to a section of itself without changing the page address', async () => {
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView')
    const { file } = testFolder({ 'plan.md': '[go](#the-2nd-part)\n\n# One\n\n## The 2nd part!\n' })
    render(view({ file: file('plan.md'), revision: '1', mode: 'preview' }))
    await userEvent.click(await screen.findByRole('link', { name: 'go' }))
    expect(scrolled.mock.contexts).toEqual([screen.getByRole('heading', { name: 'The 2nd part!' })])
    expect(screen.getByTestId('hash')).toHaveTextContent('')
    expect(window.location.hash).toBe('')
  })

  it('opens at the section its link named', async () => {
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView')
    const { file } = testFolder({ 'plan.md': '# One\n\n## Part two\n\n## Part two\n' })
    render(view({ file: file('plan.md', '#part-two-1'), revision: '1', mode: 'preview' }))
    const headings = await screen.findAllByRole('heading', { name: 'Part two' })
    // It scrolls after the headings are there: on a slow machine a moment later.
    await waitFor(() => expect(scrolled.mock.contexts).toEqual([headings[1]]))
  })

  it('shows its source first when it is over 1 MiB, and is laid out when the person says so', async () => {
    const { file } = testFolder({ 'big.md': `# Big\n\n${'word '.repeat(220_000)}\n`, 'edge.md': `# Edge\n\n${'x'.repeat((1 << 20) - 8)}` })
    const { container, unmount } = render(view({ file: file('big.md'), revision: '1', mode: 'preview' }))
    const anyway = await screen.findByRole('button', { name: 'Lay it out anyway' })
    expect(container.querySelector('.code-view')).not.toBeNull()
    expect(screen.queryByRole('heading')).toBeNull()
    await userEvent.click(anyway)
    expect(await screen.findByRole('heading', { name: 'Big' })).toBeInTheDocument()
    unmount()

    render(view({ file: file('edge.md'), revision: '1', mode: 'preview' }))
    expect(await screen.findByRole('heading', { name: 'Edge' })).toBeInTheDocument()
  })
})
