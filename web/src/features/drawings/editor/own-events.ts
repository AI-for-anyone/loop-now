import { isDrawingFile } from '../is-drawing-file'

// The editor's keys for opening a file and saving one to disk (⌘O, ⌘S, ⇧⌘S): a drawing here is saved by itself.
export function isFileKey(event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey'>): boolean {
  return (event.metaKey || event.ctrlKey) && !event.altKey && ['s', 'o'].includes(event.key.toLowerCase())
}

// What to do with files dropped on an open drawing. An .excalidraw file becomes a drawing of its own and never takes the place of the open
// one; everything else is put into the open one.
export function sortDrop(files: readonly File[]): { drawings: File[]; rest: 'insert' | 'ignore' } {
  const drawings = files.filter((file) => isDrawingFile(file.name))
  return { drawings, rest: drawings.length > 0 || files.some((file) => /\.excalidrawlib$/i.test(file.name)) ? 'ignore' : 'insert' }
}
