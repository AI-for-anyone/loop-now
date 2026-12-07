import type { IDisposable, Terminal } from '@xterm/xterm'

// Programs ask the terminal questions (where the cursor is, what kind of terminal it is, the state of a mode, a colour)
// and the screen answers by "typing" the answer back. Two cases must not answer:
// - the recent output replayed when a console attaches: those questions were asked long ago, and their answers would
//   land at the shell prompt as garbage (ReplayGate drops everything the screen sends until the replay is parsed);
// - a console the terminal does not follow now (another one typed or resized last; the server says which in driver
//   messages): the program would get the same answer twice (holdAnswers keeps its screen from answering).

// ReplayGate is shut from the moment a console attaches until its screen has parsed all of the replay.
export class ReplayGate {
  private open = true
  private generation = 0

  shut(): void {
    this.open = false
    this.generation++
  }

  // Opens once everything written so far is parsed: write must call done after the earlier writes (xterm's
  // write('', done) does). An attach in between keeps it shut.
  openAfter(write: (done: () => void) => void, then?: () => void): void {
    const generation = this.generation
    write(() => {
      if (generation !== this.generation) return
      this.open = true
      then?.()
    })
  }

  get passes(): boolean {
    return this.open
  }
}

// The window reports of CSI t (sizes, positions, titles); its other uses still apply.
const windowReports = new Set([11, 13, 14, 15, 16, 18, 19, 20, 21])

// Keeps the screen from answering the program's questions while hold() is true; the questions still change nothing
// else. Handlers added here run before xterm's own, and true means "done, skip the default".
export function holdAnswers(term: Pick<Terminal, 'parser'>, hold: () => boolean): IDisposable {
  const p = term.parser
  const always = () => hold()
  const disposables: IDisposable[] = [
    // Device attributes (primary, secondary, tertiary) and the version.
    p.registerCsiHandler({ final: 'c' }, always),
    p.registerCsiHandler({ prefix: '>', final: 'c' }, always),
    p.registerCsiHandler({ prefix: '=', final: 'c' }, always),
    p.registerCsiHandler({ prefix: '>', final: 'q' }, always),
    // Status and cursor position reports.
    p.registerCsiHandler({ final: 'n' }, always),
    p.registerCsiHandler({ prefix: '?', final: 'n' }, always),
    // Mode reports.
    p.registerCsiHandler({ intermediates: '$', final: 'p' }, always),
    p.registerCsiHandler({ prefix: '?', intermediates: '$', final: 'p' }, always),
    p.registerCsiHandler({ final: 't' }, (params) => hold() && windowReports.has(Number(params[0] ?? 0))),
    // Status strings.
    p.registerDcsHandler({ intermediates: '$', final: 'q' }, always),
    // Colour queries ("?" in place of a colour); setting a colour still applies.
    ...[4, 10, 11, 12].map((ident) => p.registerOscHandler(ident, (data) => hold() && data.includes('?'))),
  ]
  return { dispose: () => disposables.forEach((d) => d.dispose()) }
}
