import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import type { PanelFile } from '../types'
import { csvTable, type CsvTable } from './csv'

const LINE = 20
const PADDING = 11 // 5px above and below, and the line under the row
const MAX_LINES = 12 // a taller field scrolls by itself
const EXTRA_ROWS = 12 // drawn above and below the visible ones
const MAX_COLUMNS = 200
const SAMPLE_ROWS = 200
// Browsers stop at 16 to 33 million pixels: a longer table is this tall, and its scrollbar moves over more than one row at a time.
const MAX_HEIGHT = 15_000_000

const heightOf = (lines: number) => Math.min(lines, MAX_LINES) * LINE + PADDING
const WIDE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]/g
const NUMBER = /^[-+]?[$€£¥]?\d[\d.,\s]*%?$/

interface Column {
  width: number
  numeric: boolean
}

// How wide each column is and whether it holds numbers, from the header and rows spread over the whole file.
function columnsOf(table: CsvTable): Column[] {
  const count = Math.min(table.columns, MAX_COLUMNS)
  const columns = Array.from({ length: count }, () => ({ width: 0, numeric: false, words: false }))
  const samples = Math.min(table.rows, SAMPLE_ROWS)
  for (let sample = 0; sample < samples; sample++) {
    const index = Math.round((sample * (table.rows - 1)) / Math.max(samples - 1, 1))
    table.row(index).slice(0, count).forEach((cell, at) => {
      const column = columns[at]!
      const longest = Math.max(...cell.split('\n', MAX_LINES).map((line) => line.length + (line.match(WIDE)?.length ?? 0)))
      column.width = Math.max(column.width, longest * (index === 0 ? 8.6 : 7.6)) // the header is bold
      if (index === 0 || cell.trim() === '') return
      if (NUMBER.test(cell.trim())) column.numeric = true
      else column.words = true
    })
  }
  return columns.map(({ width, numeric, words }) => {
    const numbers = numeric && !words
    // Digits that line up are wider than most letters.
    return { width: Math.min(Math.max(width * (numbers ? 1.12 : 1) + 25, 56), 380), numeric: numbers }
  })
}

// Where each row after the header starts, and where the last one ends.
function topsOf(table: CsvTable): Float64Array {
  const tops = new Float64Array(Math.max(table.rows, 1))
  for (let index = 1; index < table.rows; index++) tops[index] = tops[index - 1]! + heightOf(table.lines(index))
  return tops
}

// The row (counted from 0 after the header) that is at top.
function rowAt(tops: Float64Array, top: number): number {
  let low = 0
  let high = tops.length - 1
  while (low < high) {
    const middle = (low + high + 1) >> 1
    if (tops[middle]! <= top) low = middle
    else high = middle - 1
  }
  return low
}

// A CSV or TSV file as a read-only table: the first row stays on top, and only the rows in view are in the page.
export function CsvViewer({ file, text }: { file: PanelFile; text: string }) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState({ top: 0, height: 0 })
  const table = useMemo(() => csvTable(text), [text])
  const columns = useMemo(() => columnsOf(table), [table])
  const tops = useMemo(() => topsOf(table), [table])

  useEffect(() => {
    const area = scrollRef.current!
    const update = () => setPlace((last) => (last.top === area.scrollTop && last.height === area.clientHeight ? last : { top: area.scrollTop, height: area.clientHeight }))
    update()
    const observer = new ResizeObserver(update)
    observer.observe(area)
    area.addEventListener('scroll', update, { passive: true })
    return () => {
      observer.disconnect()
      area.removeEventListener('scroll', update)
    }
  }, [])

  const header = heightOf(table.lines(0))
  const body = table.rows - 1
  const total = tops[body]!
  const tall = Math.min(total, MAX_HEIGHT)
  const view = Math.max(place.height - header, 0)
  // In a table that is taller than a page can be, the scrollbar's place stands for the same share of all rows.
  const top = tall === total ? place.top : Math.min(place.top / (tall - view), 1) * (total - view)
  const first = Math.max(rowAt(tops, top) - EXTRA_ROWS, 0)
  const last = Math.min(rowAt(tops, top + view) + EXTRA_ROWS + 1, body)
  const before = Math.max(tall === total ? tops[first]! : place.top - (top - tops[first]!), 0)
  const after = Math.max(tall - before - (tops[last]! - tops[first]!), 0)

  const numberWidth = String(body).length * 8 + 22
  const width = columns.reduce((sum, column) => sum + column.width, numberWidth)

  return (
    <>
      {table.columns > columns.length && (
        <p role="note" className="shrink-0 border-b border-hairline bg-surface-subtle px-4 py-2 text-[12.5px] text-ink-700">{t.fileViewers.table.columns(columns.length, table.columns)}</p>
      )}
      <div ref={scrollRef} tabIndex={0} role="group" aria-label={file.name} className="min-h-0 flex-1 overflow-auto overscroll-contain bg-surface-control outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--ink-500)]">
        <table aria-label={file.name} aria-rowcount={table.rows} className="w-full table-fixed border-separate border-spacing-0 text-[13px] leading-5" style={{ minWidth: width }}>
          <colgroup>
            <col style={{ width: numberWidth }} />
            {columns.map((column, index) => <col key={index} style={{ width: column.width }} />)}
            <col />
          </colgroup>
          <thead className="sticky top-0 z-20">
            <tr aria-rowindex={1}>
              <th scope="col" aria-label={t.fileViewers.table.row} className={cn(numberClass, 'z-10 border-b-hairline-strong')} />
              {columns.map((column, index) => (
                <th key={index} scope="col" title={table.row(0)[index]} className={cn(cellClass, 'border-b-hairline-strong bg-surface-subtle font-semibold text-ink', column.numeric ? 'text-right' : 'text-left')}>
                  {table.row(0)[index]}
                </th>
              ))}
              <td aria-hidden="true" className="border-b border-hairline-strong bg-surface-subtle" />
            </tr>
          </thead>
          <tbody>
            <tr aria-hidden="true" style={{ height: before }} />
            {Array.from({ length: last - first }, (_, index) => (
              <Row key={first + index} table={table} index={first + index + 1} columns={columns} />
            ))}
            <tr aria-hidden="true" style={{ height: after }} />
          </tbody>
        </table>
      </div>
    </>
  )
}

const cellClass = 'overflow-hidden border-b border-hairline px-3 py-[5px] align-top whitespace-pre text-ellipsis'
const numberClass = 'sticky left-0 border-r border-b border-r-hairline border-b-hairline bg-surface-subtle py-[5px] pr-2.5 text-right align-top font-mono text-[11.5px] font-normal text-ink-500/80 tabular-nums select-none'

const Row = memo(function Row({ table, index, columns }: { table: CsvTable; index: number; columns: Column[] }) {
  const cells = table.row(index)
  return (
    <tr aria-rowindex={index + 1} style={{ height: heightOf(table.lines(index)) }} className="group">
      <th scope="row" className={numberClass}>{index}</th>
      {columns.map((column, at) => {
        const cell = cells[at] ?? ''
        return (
          <td key={at} title={cell.length * 6 > column.width ? cell : undefined} className={cn(cellClass, 'group-hover:bg-surface-hover', column.numeric && 'text-right tabular-nums')}>
            {table.lines(index) > MAX_LINES ? <div className="overflow-y-auto" style={{ maxHeight: MAX_LINES * LINE }}>{cell}</div> : cell}
          </td>
        )
      })}
      <td aria-hidden="true" className="border-b border-hairline group-hover:bg-surface-hover" />
    </tr>
  )
})
