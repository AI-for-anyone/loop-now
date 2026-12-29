import type { Schemas } from '@/api/client'
import { config } from '@/config'

// The drawing as a picture. The server makes it from what the drawing holds now; the time of its last change is there so that an <img> asks
// again.
export const drawingPictureURL = (drawing: Pick<Schemas['Drawing'], 'id' | 'updatedAt'>, theme: 'light' | 'dark') =>
  `${config.apiBase}/drawings/${encodeURIComponent(drawing.id)}/picture.svg?${new URLSearchParams({ theme, at: drawing.updatedAt }).toString()}`
