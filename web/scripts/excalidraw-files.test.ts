import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { excalidrawFiles, packageDir, withoutOtherSites, withoutStrangersPages, workerBase } from './excalidraw-files.ts'

const files = excalidrawFiles()
const names = [...files.keys()]
const text = (end: string) => String(files.get(names.find((name) => name.endsWith(end))!))

describe('the fonts of the drawing editor', () => {
  it('are under a folder of the installed version, which may be cached forever', () => {
    expect(names.length).toBeGreaterThan(200)
    expect(names.filter((name) => !/^assets\/excalidraw-\d+\.\d+\.\d+-[0-9a-f]+\/fonts\/\w+\/[\w.-]+$/.test(name))).toEqual([])
  })

  it('hold every font of the package, the Chinese one included', () => {
    const shipped = join(packageDir, 'dist/prod/fonts')
    for (const family of readdirSync(shipped)) {
      for (const file of readdirSync(join(shipped, family))) expect(names.some((name) => name.endsWith(`/fonts/${family}/${file}`)), `${family}/${file}`).toBe(true)
    }
    expect(names.some((name) => name.includes('/fonts/Xiaolai/'))).toBe(true)
  })

  it('come each with its license and who made it', () => {
    for (const family of readdirSync(join(packageDir, 'dist/prod/fonts'))) expect(names.some((name) => name.endsWith(`/fonts/${family}/LICENSE.txt`)), family).toBe(true)
    expect(text('/Xiaolai/LICENSE.txt')).toMatch(/LXGW[\s\S]*SIL OPEN FONT LICENSE Version 1\.1/)
    expect(text('/ComicShanns/LICENSE.txt')).toMatch(/^MIT License[\s\S]*Shannon Miwa/)
    expect(text('/Liberation/LICENSE.txt')).toMatch(/LIBERATION FONT SOFTWARE[\s\S]*GNU GENERAL PUBLIC LICENSE/)
  })
})

const dist = join(packageDir, 'dist/prod')
const codeFiles = readdirSync(dist).filter((name) => name.endsWith('.js'))
const code = (name: string) => readFileSync(join(dist, name), 'utf8')

describe('the code of the drawing editor', () => {
  it('asks no other site for a font it cannot find here', () => {
    const asking = codeFiles.map(code).filter((text) => text.includes('https://esm.sh/'))
    expect(asking).toHaveLength(1)
    const changed = withoutOtherSites(asking[0]!)
    expect(changed).not.toContain('esm.sh')
    // Only the fallback is gone: the address this app gives is still used.
    expect(changed).toContain('EXCALIDRAW_ASSET_PATH')
    expect(asking[0]!.length - changed!.length).toBeLessThan(200)
  })

  it('shows no page that came with a drawing: its scripts would run', () => {
    const showing = codeFiles.map(code).filter((text) => /srcdoc/i.test(text))
    expect(showing).toHaveLength(1)
    const changed = withoutStrangersPages(showing[0]!)
    expect(changed).not.toMatch(/\.srcdoc\(/)
    expect(changed.match(/srcDoc:/g)).toEqual(['srcDoc:'])
    expect(changed).toContain('srcDoc:void 0')
    expect(showing[0]!.length - changed.length).toBeLessThan(100)
  })

  it('stops the build when the package no longer has the places that are changed', () => {
    expect(() => withoutOtherSites('const x="https://esm.sh/a"')).toThrow(/esm\.sh/)
    expect(() => withoutStrangersPages('f("iframe",{srcDoc:page(html)})')).toThrow(/srcDoc/)
  })

  it('is left alone where it has neither', () => {
    expect(withoutOtherSites('const x=1')).toBe('const x=1')
    expect(withoutStrangersPages('const x=1')).toBe('const x=1')
  })

  it('shares with its background workers only what does without a page', () => {
    const shared = workerBase()
    expect(shared.length).toBeGreaterThan(0)
    // Nothing else comes with them, least of all the editor.
    for (const name of shared) expect(code(name), name).not.toMatch(/\b(import|from)\s*["']/)
    for (const name of codeFiles.filter((file) => file.endsWith('-worker.chunk.js'))) for (const part of shared) expect(code(name), name).toContain(`"./${part}"`)
  })
})
