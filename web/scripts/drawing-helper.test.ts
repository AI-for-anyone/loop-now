import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const dependencies = (file: string): Record<string, string> => {
  const { dependencies, devDependencies } = JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'))
  return { ...dependencies, ...devDependencies }
}

// The program that draws for Agents (drawing-helper/) uses the editor's code and the fonts of the console: with another
// version its pictures and its text sizes would differ from what the person sees.
it('the console has the same version of the drawing editor as the program that draws for Agents', () => {
  const console = dependencies('../package.json')
  const helper = dependencies('../../drawing-helper/package.json')
  const editor = (all: Record<string, string>) => Object.fromEntries(Object.entries(all).filter(([name]) => name.startsWith('@excalidraw/') && name in console && name in helper))
  expect(editor(helper)).toEqual(editor(console))
})
