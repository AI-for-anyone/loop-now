import type { ExcalidrawProps } from '@excalidraw/excalidraw/types'
import type { RememberedView } from '../remembered-view'

type Start = NonNullable<ExcalidrawProps['initialState']>
type Viewport = NonNullable<Start['viewport']>

// All of a drawing in view, no larger than it is; an empty one begins where it begins. The editor measures the elements itself, after it has
// filled in what a file written by hand left out.
export const allInView = (elements: readonly object[], offsets: Viewport['offsets']): Start | undefined =>
  elements.length > 0 ? { viewport: { target: elements as unknown as Viewport['target'], fit: 'scale-down', offsets } } : undefined

// A point in the middle; the zoom is the one the editor begins with.
export const middleInView = ({ x, y }: RememberedView): Start => ({ viewport: { target: { x, y, width: 0, height: 0 }, fit: 'none' } })
