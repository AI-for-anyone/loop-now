// Handles values one at a time. Of those that come while one is being handled only the last counts, so a file that changes faster than
// it can be shown still shows versions of it, and the last one in the end.
export function newest<T>(handle: (value: T) => Promise<void>): (value: T) => void {
  let wanted: T
  let handled: { value: T } | null = null
  let running = false
  const run = async () => {
    running = true
    while (handled?.value !== wanted) {
      handled = { value: wanted }
      await handle(wanted)
    }
    running = false
  }
  return (value) => {
    wanted = value
    if (!running) void run()
  }
}
