import type { Widen } from '.'
import { drawingParts as enUS } from './en-US/drawing-parts'
import { locale } from './locale'
import { drawingParts as zhCN } from './zh-CN/drawing-parts'

export type DrawingMessages = Widen<typeof zhCN>

// The copy of everything that comes with the first drawing (features/drawings/parts.ts), for the current UI language. It is not in `t`, so
// that a console without drawings does not load it: import it only there. What is said before that is in t.drawings.
export const drawingText: DrawingMessages = locale === 'en-US' ? enUS : zhCN
