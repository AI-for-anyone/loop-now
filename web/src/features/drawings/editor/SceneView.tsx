import './assets'
import '@excalidraw/excalidraw/index.css'
import './drawings.css'
import { useState } from 'react'
import { Excalidraw, getCommonBounds } from '@excalidraw/excalidraw'
import type { ExcalidrawInitialDataState } from '@excalidraw/excalidraw/types'
import type { Schemas } from '@/api/client'
import { t } from '@/i18n'
import { locale } from '@/i18n/locale'
import { useTheme } from '@/theme/store'

// A drawing to look at, from a file: an old version, or an .excalidraw file that is not one of the project's drawings.
export default function SceneView({ scene, name }: { scene: Schemas['DrawingFile']; name: string }) {
  const { resolvedTheme } = useTheme()
  const [start] = useState(() => {
    const elements = scene.elements.filter((element) => element.isDeleted !== true)
    return {
      data: { elements, appState: { viewBackgroundColor: scene.appState?.viewBackgroundColor }, files: scene.files } as unknown as ExcalidrawInitialDataState,
      view: elements.length > 0 ? { viewport: { target: getCommonBounds(elements as unknown as Parameters<typeof getCommonBounds>[0]), fit: 'scale-down' as const, offsets: { top: 24, right: 24, bottom: 24, left: 24 } } } : undefined,
    }
  })
  return (
    <div role="group" aria-label={t.drawings.view(name)} data-own-keys="" data-view-only="" className="loop-now-drawing h-full w-full">
      <Excalidraw initialData={start.data} initialState={start.view} name={name} theme={resolvedTheme} langCode={locale === 'zh-CN' ? 'zh-CN' : 'en'} viewModeEnabled ui={false} handleKeyboardGlobally={false} aiEnabled={false} validateEmbeddable={false} />
    </div>
  )
}
