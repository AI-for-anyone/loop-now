import { Terminal } from '@xterm/xterm'
import { describe, expect, it } from 'vitest'
import { holdAnswers, ReplayGate } from './answers'

const write = (term: Terminal, data: string) => new Promise<void>((resolve) => term.write(data, resolve))

describe('the screen answering the program', () => {
  it('answers questions by default, and not while held', async () => {
    const term = new Terminal()
    const sent: string[] = []
    term.onData((data) => sent.push(data))
    let hold = false
    const answers = holdAnswers(term, () => hold)
    // Cursor position, secondary device attributes, a mode report, a status string, a colour query.
    const questions = '\x1b[6n\x1b[>c\x1b[?12$p\x1bP$qm\x1b\\\x1b]11;?\x07'
    await write(term, questions)
    expect(sent.join('')).toContain('R')
    expect(sent.join('')).toContain('c')
    const answered = sent.length
    expect(answered).toBeGreaterThanOrEqual(4)

    sent.length = 0
    hold = true
    await write(term, questions)
    expect(sent).toEqual([])
    // Writing still works while held.
    await write(term, 'hello')
    expect(term.buffer.active.getLine(0)?.translateToString(true)).toContain('hello')

    answers.dispose()
    await write(term, '\x1b[6n')
    expect(sent.length).toBe(1)
    term.dispose()
  })

  it('opens the replay gate only after everything written before it was parsed, and not for an older attach', async () => {
    const gate = new ReplayGate()
    expect(gate.passes).toBe(true)
    const pending: (() => void)[] = []
    gate.shut()
    gate.openAfter((done) => pending.push(done))
    expect(gate.passes).toBe(false)
    // A new attach before the first replay was parsed.
    gate.shut()
    let opened = 0
    gate.openAfter((done) => pending.push(done), () => opened++)
    pending[0]()
    expect(gate.passes).toBe(false)
    pending[1]()
    expect(gate.passes).toBe(true)
    expect(opened).toBe(1)
  })

  it('drops what the screen answers to a replayed question when used with xterm', async () => {
    const term = new Terminal()
    const gate = new ReplayGate()
    const sent: string[] = []
    term.onData((data) => {
      if (gate.passes) sent.push(data)
    })
    gate.shut()
    // The replay: vim asked for the cursor position and the terminal type long ago.
    term.write('\x1b[6n\x1b[>c$ ')
    await new Promise<void>((resolve) => gate.openAfter((done) => term.write('', done), resolve))
    expect(sent).toEqual([])
    // A question asked now is answered.
    await write(term, '\x1b[6n')
    expect(sent.join('').startsWith('\x1b[')).toBe(true)
    expect(sent.join('').endsWith('R')).toBe(true)
    term.dispose()
  })
})
