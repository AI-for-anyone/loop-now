import { describe, expect, it } from 'vitest'
import { drawingNameOf, readScene } from './drawing-file'
import { isDrawingFile } from './is-drawing-file'

describe('a dropped file', () => {
  it('is a drawing by its name', () => {
    expect(isDrawingFile('Plan.excalidraw')).toBe(true)
    expect(isDrawingFile('Plan.EXCALIDRAW')).toBe(true)
    expect(isDrawingFile('Plan.excalidraw.png')).toBe(false)
    expect(isDrawingFile('library.excalidrawlib')).toBe(false)
  })

  it('gives the drawing a name the server takes', () => {
    expect(drawingNameOf('Plan.excalidraw')).toBe('Plan')
    expect(drawingNameOf('..a/b:c?.excalidraw')).toBe('a b c')
    expect(drawingNameOf(`${'x'.repeat(100)}.excalidraw`)).toHaveLength(80)
    expect(drawingNameOf('???.excalidraw')).toBeNull()
  })

  it('holds elements, or is no drawing', () => {
    expect(readScene('{"type":"excalidraw","elements":[],"files":{}}')).toMatchObject({ elements: [] })
    for (const text of ['', '[]', 'null', '{"elements":{}}', '{"type":"excalidrawlib","libraryItems":[]}']) expect(readScene(text)).toBeNull()
  })
})
