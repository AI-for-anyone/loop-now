// The lines of a Prompt change, as a manage card shows it: the lines both keep, and the ones removed and added (the server sends only
// the part that differs, with a few unchanged lines around it; see PermissionManageChange.prompt).
export type DiffLine = { kind: 'same' | 'removed' | 'added'; text: string }

// Above this many line pairs the two parts are shown whole, one removed and one added, instead of being matched line by line.
const MAX_PAIRS = 400_000

export function promptDiff(from: string, to: string): DiffLine[] {
  const a = from.split('\n')
  const b = to.split('\n')
  if (a.length * b.length > MAX_PAIRS) {
    return [...a.map((text) => ({ kind: 'removed' as const, text })), ...b.map((text) => ({ kind: 'added' as const, text }))]
  }
  // The longest run of lines both keep, by dynamic programming from the end.
  const keep: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      keep[i][j] = a[i] === b[j] ? keep[i + 1][j + 1] + 1 : Math.max(keep[i + 1][j], keep[i][j + 1])
    }
  }
  const lines: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      lines.push({ kind: 'same', text: a[i] })
      i++
      j++
    } else if (keep[i + 1][j] >= keep[i][j + 1]) {
      lines.push({ kind: 'removed', text: a[i++] })
    } else {
      lines.push({ kind: 'added', text: b[j++] })
    }
  }
  while (i < a.length) lines.push({ kind: 'removed', text: a[i++] })
  while (j < b.length) lines.push({ kind: 'added', text: b[j++] })
  return lines
}
