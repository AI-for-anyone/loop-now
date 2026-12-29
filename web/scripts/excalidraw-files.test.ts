import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { excalidrawFiles, packageDir, withAllChinese, withOwnHelp, withoutOtherSites, withoutStrangersPages, withWindowsForThePage, workerBase } from './excalidraw-files.ts'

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

  it('has a help window without the links to other sites, and with a button that closes it', () => {
    const helping = codeFiles.map(code).filter((text) => text.includes('className:"HelpDialog"'))
    expect(helping).toHaveLength(1)
    const linkRow = /([\w$]+)=\(\)=>[\w$]+\("div",\{className:"HelpDialog__header"/.exec(helping[0]!)![1]!
    expect(helping[0]!.split(`(${linkRow},{})`)).toHaveLength(2)
    const changed = withOwnHelp(helping[0]!)
    expect(changed).not.toContain(`(${linkRow},{})`)
    expect(changed).toMatch(/className:"HelpDialog",showCloseButton:!0,children:\[[\w$]+\([\w$]+,\{title:[\w$]+\("helpDialog\.shortcuts"\)/)
    expect(changed.match(/"(CtrlOrCmd|Alt)\+"\+[\w$]+\("keys\.arrows",null,"Arrow Key"\)|`\$\{[\w$]+\("keys\.wheel",null,"Wheel"\)\}\+\$\{/g)).toHaveLength(3)
  })

  it('makes its windows as large as the page has room for, not the editor in a narrow panel', () => {
    const opening = codeFiles.map(code).filter((text) => text.includes('"Dialog--fullscreen"'))
    expect(opening).toHaveLength(1)
    const changed = withWindowsForThePage(opening[0]!)
    expect(changed).toMatch(/([\w$]+)=[\w$]+\(\)\.formFactor==="phone"&&matchMedia\("[^"]+"\)\.matches;[\s\S]{1,1500}\{"Dialog--fullscreen":\1\}/)
    expect(changed).toMatch(/classList\.toggle\("excalidraw--mobile",[\w$]+\.formFactor==="phone"&&matchMedia\("[^"]+"\)\.matches\)/)
    // The editor itself still goes by its own size, and so does all else in it.
    expect(changed).toMatch(/"excalidraw--mobile":this\.editorInterface\.formFactor==="phone",/)
    expect(changed.match(/matchMedia\("\(max-width: 599px/g)).toHaveLength(2)
  })

  it('has a Chinese text for each English one that Loop Now can show', async () => {
    const locale = (start: string) => join(dist, 'locales', readdirSync(join(dist, 'locales')).find((name) => name.startsWith(start) && name.endsWith('.js'))!)
    const keysOf = (texts: object, at = ''): string[] => Object.entries(texts).flatMap(([key, text]) => (typeof text === 'object' ? keysOf(text, `${at}${key}.`) : text ? [at + key] : []))
    const chineseOf = (code: string) => {
      const name = /([\w$]+) as default\b/.exec(code)![1]!
      return new Function(`${code.replace(/import\s*"[^"]+";?/g, '').replace(/export\s*\{[^}]*\};?/, '')};return ${name}`)() as Record<string, Record<string, string>>
    }
    const { default: english } = (await import(/* @vite-ignore */ pathToFileURL(locale('en-')).href)) as { default: object }
    const own = readFileSync(locale('zh-CN'), 'utf8')
    const [before, after] = [chineseOf(own), chineseOf(withAllChinese(own))]
    const has = new Set(keysOf(after))
    // Excalidraw's own service: nothing of it is shown.
    expect(keysOf(english).filter((key) => !has.has(key))).toEqual(['labels.tryExcalidrawPlus', 'labels.plusFreeTrial', 'alerts.collabNewerVersion'])
    expect(after.imageExportDialog!.header).toBe(before.imageExportDialog!.header)
    expect(keysOf(after).length).toBeGreaterThan(keysOf(before).length + 40)
  })

  it('stops the build when the package no longer has the places that are changed', () => {
    expect(() => withAllChinese('export default {}')).toThrow(/withAllChinese/)
    expect(() => withoutOtherSites('const x="https://esm.sh/a"')).toThrow(/esm\.sh/)
    expect(() => withoutStrangersPages('f("iframe",{srcDoc:page(html)})')).toThrow(/srcDoc/)
    expect(() => withOwnHelp('f(D,{className:"HelpDialog",children:[a,b]})')).toThrow(/withOwnHelp/)
    expect(() => withWindowsForThePage('f(D,{className:g({"Dialog--fullscreen":wide(x)})})')).toThrow(/withWindowsForThePage/)
  })

  it('is left alone where it has none of them', () => {
    for (const change of [withoutOtherSites, withoutStrangersPages, withOwnHelp, withWindowsForThePage]) expect(change('const x=1')).toBe('const x=1')
  })

  it('shares with its background workers only what does without a page', () => {
    const shared = workerBase()
    expect(shared.length).toBeGreaterThan(0)
    // Nothing else comes with them, least of all the editor.
    for (const name of shared) expect(code(name), name).not.toMatch(/\b(import|from)\s*["']/)
    for (const name of codeFiles.filter((file) => file.endsWith('-worker.chunk.js'))) for (const part of shared) expect(code(name), name).toContain(`"./${part}"`)
  })
})
