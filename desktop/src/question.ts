// The question before "Restart and Update" is asked by the console page in the window (web/src/features/desktop/UpdateQuestion.tsx)
// rather than by a native message box. On macOS no Electron message box gives both Return and Escape to Cancel: Electron 45 binds Escape
// to cancelId by replacing the Return key of that same button (shell/browser/ui/message_box_mac.mm), NSAlert is then left without a
// default button, and on macOS 26 Return pressed "Restart and Update" (verify of 3277afbf); with defaultId and cancelId on different
// buttons, Escape or Return reaches the other one. The page's dialog focuses Cancel, so Return presses it and Escape closes the dialog;
// only a click on "Restart and Update" restarts.
export type PageQuestion = { message: string; detail: string; cancel: string; confirm: string }

// Main process → page: a question { id, ...PageQuestion }, or { id, closed: true } when the shell no longer waits for its answer.
export const questionChannel = 'loop-now:update-question'
// Page → main process: { id, restart }, restart true only for a click on "Restart and Update".
export const questionAnswerChannel = 'loop-now:update-question-answer'
// Page → main process: whether the page shows questions (preload sends it as the page starts and stops listening).
export const questionListeningChannel = 'loop-now:update-question-listening'

export class PageQuestions {
  private listening = false
  private next = 0
  private readonly pending = new Map<string, (restart: boolean) => void>()

  constructor(private readonly send: (channel: string, value: unknown) => void) {}

  get canAsk(): boolean {
    return this.listening
  }

  // The page started or stopped listening; questions it can no longer answer count as Cancel.
  setListening(on: boolean): void {
    this.listening = on
    if (!on) this.dropAll()
  }

  // The page went away (another page loaded, a reload, a crash): its questions count as Cancel, and the next page says again whether it
  // listens.
  pageGone(): void {
    this.setListening(false)
  }

  // Resolves to true only when the person clicked "Restart and Update".
  ask(question: PageQuestion): Promise<boolean> {
    const id = `q${++this.next}`
    return new Promise((resolve) => {
      this.pending.set(id, resolve)
      this.send(questionChannel, { id, ...question })
    })
  }

  // The page's answer; answers to unknown or already answered questions are ignored.
  answer(id: unknown, restart: unknown): void {
    if (typeof id !== 'string') return
    const resolve = this.pending.get(id)
    if (!resolve) return
    this.pending.delete(id)
    resolve(restart === true)
  }

  private dropAll(): void {
    for (const [id, resolve] of this.pending) {
      this.send(questionChannel, { id, closed: true })
      resolve(false)
    }
    this.pending.clear()
  }
}
