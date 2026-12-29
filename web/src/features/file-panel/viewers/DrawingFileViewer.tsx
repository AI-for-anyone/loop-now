import { useMemo } from 'react'
import SceneView from '@/features/drawings/editor/SceneView'
import { readScene } from '@/features/drawings/drawing-file'
import { drawingText } from '@/i18n/drawing-parts'
import { ViewerNote } from './ViewerNote'

// An .excalidraw file that is not one of the project's drawings: to look at, in the same editor.
export function DrawingFileViewer({ text, name }: { text: string; name: string }) {
  const scene = useMemo(() => readScene(text), [text])
  if (!scene) return <ViewerNote>{drawingText.failed.notADrawing(name)}</ViewerNote>
  return <SceneView key={text} scene={scene} name={name} />
}
