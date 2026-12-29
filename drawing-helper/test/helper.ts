// Runs the built program (npm run build) as the server does and asks it over its standard input and output.
import { type ChildProcess, spawn } from 'node:child_process'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..')
export const program = join(root, 'dist', 'main.js')
export const fonts = join(root, 'node_modules', '@excalidraw', 'excalidraw', 'dist', 'prod', 'fonts')

// An element as the program gives it: the editor's own JSON.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = any

export class Helper {
  process!: ChildProcess
  readonly lines: string[] = [] // everything it wrote to standard output
  stderr = ''
  #args: string[]
  #waiting = new Map<unknown, { line: string; resolve: (answer: Json) => void; reject: (error: Error) => void }>()
  #next = 0

  constructor(args = ['--fonts', fonts]) {
    this.#args = args
    this.#start()
  }

  #start() {
    this.process = spawn(process.execPath, [program, ...this.#args], { stdio: ['pipe', 'pipe', 'pipe'] })
    this.process.stderr!.setEncoding('utf8').on('data', (text) => (this.stderr += text))
    this.process.stdin!.on('error', () => {})
    // Not node:readline, for which a line can also end inside a text of JSON (U+2028).
    let rest = ''
    this.process.stdout!.setEncoding('utf8').on('data', (chunk) => {
      const lines = (rest + chunk).split('\n')
      rest = lines.pop()!
      lines.forEach((line) => this.#take(line))
    })
    this.process.once('close', (code) => {
      const waiting = [...this.#waiting.values()]
      if (!waiting.length) return
      if (code !== 0) return waiting.forEach(({ reject }) => reject(new Error(`the program ended with ${code}: ${this.stderr}`)))
      // It ends by itself after a very large picture, perhaps just as something is asked.
      this.#start()
      waiting.forEach(({ line }) => this.write(line))
    })
  }

  #take(line: string) {
    this.lines.push(line)
    const answer = JSON.parse(line)
    this.#waiting.get(answer.id)?.resolve(answer)
    this.#waiting.delete(answer.id)
  }

  write(text: string) {
    this.process.stdin!.write(text)
  }

  // The whole answer: { id, ok, result } or { id, ok, error, refused }.
  answer(request: Json): Promise<Json> {
    const id = `t${++this.#next}`
    const line = `${JSON.stringify({ id, ...request })}\n`
    if (this.process.exitCode === 0) this.#start()
    return new Promise((resolve, reject) => {
      this.#waiting.set(id, { line, resolve, reject })
      this.write(line)
    })
  }

  async ask(request: Json): Promise<Json> {
    const answer = await this.answer(request)
    if (!answer.ok) throw new Error(answer.error)
    return answer.result
  }

  // What it says when it does not do what was asked.
  async refusal(request: Json): Promise<string> {
    const answer = await this.answer(request)
    if (answer.ok) throw new Error(`expected a refusal, got ${JSON.stringify(answer.result).slice(0, 300)}`)
    if (!answer.refused) throw new Error(`expected a refusal, but it failed: ${answer.error}`)
    return answer.error
  }

  close(): Promise<number | null> {
    this.process.stdin!.end()
    return new Promise((resolve) => (this.process.exitCode !== null ? resolve(this.process.exitCode) : this.process.once('exit', resolve)))
  }
}

export const alive = (elements: Json[]) => elements.filter((element) => !element.isDeleted)
export const byId = (elements: Json[]) => new Map<string, Json>(elements.map((element) => [element.id, element]))
export const labelOf = (elements: Json[], id: string) => alive(elements).find((element) => element.type === 'text' && element.containerId === id)
