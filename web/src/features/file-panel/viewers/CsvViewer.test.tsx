import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ViewerProps } from '../types'
import { testFolder } from '@/test/file-panel'
import { FileBody } from '.'

const view = (props: ViewerProps) => (
  <MemoryRouter>
    <FileBody {...props} />
  </MemoryRouter>
)
// The rows with cells: the header and those in view.
const shown = () => screen.getAllByRole('row').map((row) => within(row).queryAllByRole('cell').map((cell) => cell.textContent))
const scroller = () => screen.getByRole('table').parentElement!

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
})

describe('a CSV file', () => {
  it('is a table with its first row as the header', async () => {
    const { file } = testFolder({ 'people.csv': 'name;age\nAnn;3\n"Bo; b";4\n' })
    render(view({ file: file('people.csv'), revision: '1', mode: 'preview' }))
    expect(await screen.findByRole('table', { name: 'people.csv' })).toBeInTheDocument()
    expect(screen.getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual(['', 'name', 'age'])
    expect(shown().slice(1)).toEqual([['Ann', '3'], ['Bo; b', '4']])
  })

  it('has only the rows in view in the page, whatever its size', async () => {
    const { file } = testFolder({ 'big.csv': `id,name\n${Array.from({ length: 100_000 }, (_, i) => `${i + 1},row ${i + 1}`).join('\n')}\n` })
    render(view({ file: file('big.csv'), revision: '1', mode: 'preview' }))
    const table = await screen.findByRole('table')
    expect(table).toHaveAttribute('aria-rowcount', '100001')
    expect(screen.getAllByRole('row').length).toBeLessThan(100)
    expect(screen.getByRole('cell', { name: 'row 1' })).toBeInTheDocument()

    Object.defineProperty(scroller(), 'scrollTop', { value: 1_000_000, configurable: true })
    fireEvent.scroll(scroller())
    await waitFor(() => expect(screen.queryByRole('cell', { name: 'row 1' })).toBeNull())
    expect(screen.getAllByRole('row').length).toBeLessThan(100)
    const first = Number(screen.getAllByRole('row')[1]!.getAttribute('aria-rowindex'))
    expect(screen.getByRole('cell', { name: `row ${first}` })).toBeInTheDocument()
  })

  it('reaches the last row of a file with more rows than a page can be tall', async () => {
    const { file } = testFolder({ 'huge.csv': `n\n${'1\n'.repeat(899_999)}last\n` })
    render(view({ file: file('huge.csv'), revision: '1', mode: 'preview' }))
    const table = await screen.findByRole('table')
    const height = [...table.querySelectorAll<HTMLElement>('tr[style]')].reduce((sum, row) => sum + parseFloat(row.style.height || '0'), 0)
    expect(height).toBeLessThan(16_000_000)
    Object.defineProperty(scroller(), 'scrollTop', { value: height, configurable: true })
    fireEvent.scroll(scroller())
    expect(await screen.findByRole('cell', { name: 'last' })).toBeInTheDocument()
  })

  it('keeps its place when a new version arrives', async () => {
    const { file, files } = testFolder({ 'data.csv': 'a\n1\n' })
    const { rerender } = render(view({ file: file('data.csv'), revision: '1', mode: 'preview' }))
    await screen.findByRole('cell', { name: '1' })
    const area = scroller()
    files['data.csv'] = 'a\n1\n2\n'
    rerender(view({ file: file('data.csv'), revision: '2', mode: 'preview' }))
    await screen.findByRole('cell', { name: '2' })
    expect(scroller()).toBe(area)
  })

  it('shows the first 200 columns and says how many there are', async () => {
    const { file } = testFolder({ 'wide.csv': `${Array.from({ length: 300 }, (_, i) => `c${i}`).join(',')}\n` })
    render(view({ file: file('wide.csv'), revision: '1', mode: 'preview' }))
    expect(await screen.findByText('Showing the first 200 of 300 columns.')).toBeInTheDocument()
    expect(screen.getAllByRole('columnheader')).toHaveLength(201)
  })

  it('gives a header, which is bold, more room than the same text in a row', async () => {
    const { file } = testFolder({ 'sales.csv': 'Quarterly amount,x\ny,Quarterly amount\n' })
    const { container } = render(view({ file: file('sales.csv'), revision: '1', mode: 'preview' }))
    await screen.findByRole('table')
    const [, header, row] = [...container.querySelectorAll('col')].map((col) => parseFloat(col.style.width))
    expect(header).toBeGreaterThan(row!)
  })

  it('makes a column wide enough for what comes further down in a long file', async () => {
    const rows = (from: number) => Array.from({ length: 5000 }, (_, i) => `${from + i},x`).join('\n')
    const { file } = testFolder({ 'growing.csv': `id,name\n${rows(1)}\n${rows(1_000_000_000)}\n`, 'long.csv': `id,name\n${rows(1_000_000_000)}\n` })
    const width = async (path: string) => {
      const { container, unmount } = render(view({ file: file(path), revision: '1', mode: 'preview' }))
      await screen.findByRole('table')
      const found = container.querySelectorAll('col')[1]!.style.width
      unmount()
      return found
    }
    expect(await width('growing.csv')).toBe(await width('long.csv'))
  })

  it('says when it has no rows', async () => {
    const { file } = testFolder({ 'blank.csv': '\n\n' })
    render(view({ file: file('blank.csv'), revision: '1', mode: 'preview' }))
    expect(await screen.findByText('This file is empty.')).toBeInTheDocument()
  })
})
