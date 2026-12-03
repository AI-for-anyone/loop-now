// soon returns a function that runs fire once for a burst of calls: a quiet moment (quiet ms) after the last call, but
// no later than maxWait ms after the first call of the burst, so changes that never stop (a page that updates its
// title every few ms) are still sent, at least every maxWait ms.
export function soon(fire: () => void, quiet: number, maxWait: number): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let due = 0
  return () => {
    const now = Date.now()
    if (timer === undefined) due = now + maxWait
    else clearTimeout(timer)
    timer = setTimeout(
      () => {
        timer = undefined
        fire()
      },
      Math.max(0, Math.min(quiet, due - now)),
    )
  }
}
