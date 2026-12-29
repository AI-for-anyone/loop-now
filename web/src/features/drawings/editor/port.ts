import { CaptureUpdateAction, isInvisiblySmallElement, reconcileElements, restoreElements } from '@excalidraw/excalidraw'
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types'
import type { DrawingAppState, DrawingElement, EditorPort, PictureFile } from '../session'

type Elements = ReturnType<ExcalidrawImperativeAPI['getSceneElementsIncludingDeleted']>
type Files = Parameters<ExcalidrawImperativeAPI['addFiles']>[0]

// The editor's settings that belong to the drawing (DrawingAppState), out of all it has.
export function drawingAppState(state: object): DrawingAppState {
  const { viewBackgroundColor, gridSize, gridStep, gridModeEnabled, lockedMultiSelections } = state as Required<DrawingAppState>
  return { viewBackgroundColor, gridSize, gridStep, gridModeEnabled, lockedMultiSelections }
}

export const asFiles = (files: readonly PictureFile[]) => files.map((file) => ({ ...file, created: Date.now() })) as unknown as Files

// Excalidraw as the drawing's connection uses it.
export function editorPort(api: ExcalidrawImperativeAPI): EditorPort {
  return {
    // One that is just being drawn and has no size yet is not worth keeping: the editor drops it when it loads a drawing.
    elements: () => api.getSceneElementsIncludingDeleted().filter((element) => element.isDeleted || !isInvisiblySmallElement(element)) as unknown as DrawingElement[],
    appState: () => drawingAppState(api.getAppState()),
    files: () => api.getFiles() as unknown as ReturnType<EditorPort['files']>,
    apply: ({ elements, appState, undoable }) => {
      const here = api.getSceneElementsIncludingDeleted()
      // What the person is just drawing or writing stays theirs; everything else follows the higher version.
      const merged = reconcileElements(here, restoreElements(elements as unknown as Elements, here) as unknown as Parameters<typeof reconcileElements>[1], api.getAppState())
      api.updateScene({
        elements: merged,
        ...(appState && { appState: appState as Parameters<typeof api.updateScene>[0]['appState'] }),
        captureUpdate: undoable ? CaptureUpdateAction.IMMEDIATELY : CaptureUpdateAction.NEVER,
      })
    },
    addFiles: (files) => api.addFiles(asFiles(files)),
  }
}
