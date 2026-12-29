import { screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { drawingText } from '@/i18n/drawing-parts'
import { renderWithQuery } from '@/test/render'
import { DrawingFileViewer } from './DrawingFileViewer'

vi.mock('@/features/drawings/editor/SceneView', () => ({
  default: ({ scene, name }: { scene: { elements: unknown[] }; name: string }) => <div>{`${name}: ${scene.elements.length}`}</div>,
}))

it('shows what an .excalidraw file has', () => {
  renderWithQuery(<DrawingFileViewer name="Idea.excalidraw" text={JSON.stringify({ type: 'excalidraw', elements: [{ id: 'a', type: 'rectangle' }] })} />)
  expect(screen.getByText('Idea.excalidraw: 1')).toBeInTheDocument()
})

it('says so when the file is no drawing', () => {
  renderWithQuery(<DrawingFileViewer name="Idea.excalidraw" text="not a drawing" />)
  expect(screen.getByText(drawingText.failed.notADrawing('Idea.excalidraw'))).toBeInTheDocument()
})
