// Gives memory back. The program needs little when nothing is asked of it, but Node keeps what a request took for good: after a few
// hundred different Chinese characters, half a gigabyte.
import { getHeapStatistics, setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'

setFlagsFromString('--expose-gc')
const collect = runInNewContext('gc') as (how: { type: 'major'; execution: 'sync'; flavor: 'last-resort' }) => void

let kept = 0 // by Node, after the last time
export function giveBack(over: number) {
  const size = () => getHeapStatistics().total_heap_size
  if (size() < Math.max(over, kept * 1.5)) return
  collect({ type: 'major', execution: 'sync', flavor: 'last-resort' })
  kept = size()
}

const pause = 300 // milliseconds without a request
const tooMuch = 300 << 20
let timer: NodeJS.Timeout | undefined

// After a request, when no other follows. What a very large picture took outside of Node's own memory only comes back with the end of the
// program; the server starts it again with the next request.
export function giveBackSoon() {
  clearTimeout(timer)
  timer = setTimeout(() => {
    kept = 0
    giveBack(50 << 20)
    if (process.memoryUsage.rss() > tooMuch) process.exit(0)
  }, pause)
}
