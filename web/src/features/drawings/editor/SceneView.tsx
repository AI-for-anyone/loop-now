import './assets'
import '@excalidraw/excalidraw/index.css'
import './drawings.css'
import { useState } from 'react'
import { Excalidraw } from '@excalidraw/excalidraw'
import type { ExcalidrawInitialDataState } from '@excalidraw/excalidraw/types'
import type { Schemas } from '@/api/client'
import { drawingText } from '@/i18n/drawing-parts'
import { locale } from '@/i18n/locale'
import { useTheme } from '@/theme/store'
import { allInView } from './views'

// A drawing to look at, from a file: an old version, or an .excalidraw file that is not one of the project's drawings.
export default function SceneView({ scene, name }: { scene: Schemas['DrawingFile']; name: string }) {
  const { resolvedTheme } = useTheme()
  const [start] = useState(() => {
    const elements = scene.elements.filter((element) => element.isDeleted !== true)
    return {
      data: { elements, appState: { viewBackgroundColor: scene.appState?.viewBackgroundColor }, files: scene.files } as unknown as ExcalidrawInitialDataState,
      state: allInView(elements, { top: 24, right: 24, bottom: 24, left: 24 }),
    }
  })
  return (
    <div role="group" aria-label={drawingText.view(name)} data-own-keys="" data-view-only="" className="loop-now-drawing h-full w-full">
      <Excalidraw initialData={start.data} initialState={start.state} name={name} theme={resolvedTheme} langCode={locale === 'zh-CN' ? 'zh-CN' : 'en'} viewModeEnabled ui={false} handleKeyboardGlobally={false} aiEnabled={false} validateEmbeddable={false} />
    </div>
  )
}
