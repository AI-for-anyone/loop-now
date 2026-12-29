import type { Schemas } from '@/api/client'

const EXTENSION = /\.excalidraw$/i

export const isDrawingFile = (name: string) => EXTENSION.test(name)

// The name of a drawing made of a file, within the rules of DrawingName; null when nothing of the file's name can be kept.
export function drawingNameOf(fileName: string): string | null {
  const name = fileName
    .replace(EXTENSION, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, ' ')
    .replace(/^[\s.]+/, '')
    .trim()
  return [...name].slice(0, 80).join('').trim() || null
}

// What an .excalidraw file holds; null when it is something else.
export function readScene(text: string): Schemas['DrawingFile'] | null {
  try {
    const scene: unknown = JSON.parse(text)
    return typeof scene === 'object' && scene !== null && 'elements' in scene && Array.isArray(scene.elements) ? (scene as Schemas['DrawingFile']) : null
  } catch {
    return null
  }
}
