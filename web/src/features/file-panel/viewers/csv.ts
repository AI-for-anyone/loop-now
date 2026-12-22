// A CSV or TSV file (text with LF line endings) as a table. Only where each row is gets read up front; a row is taken apart when it is
// shown, so a file of a million rows opens in a moment.
export interface CsvTable {
  // The rows that are not empty, the header among them.
  rows: number
  // The columns of the widest row.
  columns: number
  row: (index: number) => string[]
  // The lines of the row's tallest field (a quoted field may have line breaks).
  lines: (index: number) => number
}

const QUOTE = 34
const NEWLINE = 10
const SEPARATORS = [',', ';', '\t']
const SAMPLE_CHARS = 1 << 16
const SAMPLE_ROWS = 50

// Where the quoted field that opens at open ends, or -1 when it never closes: then the quote is an ordinary character.
function closingQuote(text: string, open: number): number {
  for (let at = open + 1; ; at += 2) {
    at = text.indexOf('"', at)
    if (at < 0) return -1
    if (text.charCodeAt(at + 1) !== QUOTE) return at
  }
}

function linesIn(text: string, start: number, end: number): number {
  let lines = 1
  for (let at = text.indexOf('\n', start); at >= 0 && at < end; at = text.indexOf('\n', at + 1)) lines++
  return lines
}

function fieldsOf(text: string, start: number, end: number, separator: string): string[] {
  const fields: string[] = []
  let at = start
  for (;;) {
    let field = ''
    const close = text.charCodeAt(at) === QUOTE && at < end ? closingQuote(text, at) : -1
    if (close >= 0) {
      field = text.slice(at + 1, close).replaceAll('""', '"')
      at = close + 1
    }
    const next = text.indexOf(separator, at)
    const stop = next < 0 || next >= end ? end : next
    fields.push(field + text.slice(at, stop))
    if (stop === end) return fields
    at = stop + 1
  }
}

export function csvTable(text: string, separator = findSeparator(text), maxRows = Infinity): CsvTable {
  const starts: number[] = []
  const ends: number[] = []
  const tallest: number[] = []
  const mark = separator.charCodeAt(0)
  let columns = 0
  let at = 0
  while (at < text.length && starts.length < maxRows) {
    const start = at
    let fields = 1
    let lines = 1
    let opens = true // whether a field starts here
    for (; at < text.length; at++) {
      const char = text.charCodeAt(at)
      if (opens && char === QUOTE) {
        const close = closingQuote(text, at)
        if (close >= 0) {
          lines = Math.max(lines, linesIn(text, at, close))
          at = close
        }
        opens = false
      } else if (char === NEWLINE) break
      else {
        opens = char === mark
        if (opens) fields++
      }
    }
    if (at > start) {
      starts.push(start)
      ends.push(at)
      tallest.push(lines)
      columns = Math.max(columns, fields)
    }
    at++
  }
  return {
    rows: starts.length,
    columns,
    row: (index) => fieldsOf(text, starts[index]!, ends[index]!, separator),
    lines: (index) => tallest[index]!,
  }
}

// The separator that splits the first rows most evenly into more than one column; a comma when none does.
export function findSeparator(text: string): string {
  let best = { separator: ',', even: 0, columns: 1 }
  const cut = text.length > SAMPLE_CHARS ? text.lastIndexOf('\n', SAMPLE_CHARS) : -1
  const sample = cut > 0 ? text.slice(0, cut) : text.slice(0, SAMPLE_CHARS)
  for (const separator of SEPARATORS) {
    const table = csvTable(sample, separator, SAMPLE_ROWS)
    if (table.rows === 0) continue
    const widths = Array.from({ length: table.rows }, (_, index) => table.row(index).length)
    const columns = widths[0]!
    const even = columns > 1 ? widths.filter((width) => width === columns).length / widths.length : 0
    if (even > best.even || (even === best.even && even > 0 && columns > best.columns)) best = { separator, even, columns }
  }
  return best.separator
}
