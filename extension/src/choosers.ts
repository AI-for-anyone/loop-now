// File choosers the pages of Agent tabs asked for while the extension drove them. The extension has Chrome catch every
// chooser in a tab it acts in (Page.setInterceptFileChooserDialog), so no system window opens over the person's Chrome;
// these are what was caught, by tab: the action that opened one says so in its result (or, when the page opened it a
// moment later, the next result on the tab does), and upload_file waits for the one its click opens.

export interface Chooser {
  // The file field it is for (Chrome's backend node id); none when the page asked through its own picker
  // (showOpenFilePicker, showSaveFilePicker, showDirectoryPicker), which no field answers.
  backendNodeId?: number
  // The field takes several files.
  multiple: boolean
  // The debugger session of the frame it opened in, when that is a frame of another site inside the page.
  sessionId?: string
  // When it opened (Date.now()).
  at: number
  // The field's ref (as read_page gives refs), when it is in the page itself; looked up as the chooser comes.
  ref?: Promise<string | undefined>
}

interface Kept extends Chooser {
  told: boolean
}

export class Choosers {
  private last = new Map<number, Kept>()
  private waiters = new Map<number, Set<(c: Chooser | undefined) => void>>()

  // opened keeps the chooser a tab's page asked for; a waiter for one on that tab takes it.
  opened(tabId: number, c: Chooser): void {
    const waiting = this.waiters.get(tabId)
    if (waiting && waiting.size > 0) {
      const [first] = waiting
      waiting.delete(first)
      this.last.set(tabId, { ...c, told: true })
      first(c)
      return
    }
    this.last.set(tabId, { ...c, told: false })
  }

  // take is the chooser of a tab opened at or after since that nobody was told about yet (and tells it).
  take(tabId: number, since: number): Chooser | undefined {
    const c = this.last.get(tabId)
    if (!c || c.told || c.at < since) return undefined
    c.told = true
    return c
  }

  // untold is the chooser of a tab nobody was told about yet, whenever it opened (and tells it).
  untold(tabId: number): Chooser | undefined {
    return this.take(tabId, 0)
  }

  // wait waits up to ms for a chooser of a tab opened at or after since (one already there counts).
  wait(tabId: number, since: number, ms: number): Promise<Chooser | undefined> {
    const now = this.take(tabId, since)
    if (now || ms <= 0) return Promise.resolve(now)
    return new Promise((resolve) => {
      let set = this.waiters.get(tabId)
      if (!set) this.waiters.set(tabId, (set = new Set()))
      const done = (c: Chooser | undefined): void => {
        clearTimeout(timer)
        set!.delete(done)
        resolve(c)
      }
      const timer = setTimeout(() => done(undefined), ms)
      set.add(done)
    })
  }

  // forget drops a tab's chooser and ends the waits for one (the tab closed, or the extension let go of it).
  forget(tabId: number): void {
    this.last.delete(tabId)
    for (const done of this.waiters.get(tabId) ?? []) done(undefined)
    this.waiters.delete(tabId)
  }
}

// chooserNote tells the Agent that its action made the page ask for a file, that nothing opened, and how to upload:
// with the field's ref, or, when the field has none (in a frame of another site), the point it clicked.
export async function chooserNote(tabId: number, c: Chooser, point: { x: number; y: number } | null, refWaitMs = 1000): Promise<string> {
  if (c.backendNodeId === undefined) {
    return (
      'The page asked to pick a file or folder with its own picker (showOpenFilePicker and the like); no system window opened, and the page was told nothing was picked. ' +
      'upload_file cannot fill that picker: look for a file field or another button for adding files on the page.'
    )
  }
  const ref = c.ref ? await Promise.race([c.ref.catch(() => undefined), new Promise<undefined>((r) => setTimeout(r, refWaitMs))]) : undefined
  const takes = c.multiple ? 'takes several files' : 'takes one file'
  let how: string
  if (ref) how = `use upload_file with tabId ${tabId}, ref ${ref} and the files' absolute paths`
  else if (point) how = `use upload_file with tabId ${tabId}, x ${point.x} and y ${point.y} (the point that opened it) and the files' absolute paths`
  else how = `use upload_file with tabId ${tabId}, the ref of the button that opened it and the files' absolute paths`
  return `The page asked for a file (its file field ${takes}); no system window opened. To upload, ${how}.`
}
