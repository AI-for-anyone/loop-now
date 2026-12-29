import { describe, expect, it } from 'vitest'
import type { Schemas } from '@/api/client'
import { runtimeName } from '@/test/runtimes'
import { buildSteps } from './timeline-steps'

type Tool = Extract<Schemas['TimelineEntry'], { type: 'tool' }>
type Drawing = NonNullable<Tool['drawing']>

const id = '00000000-0000-7000-8000-00000d000001'
const call = (drawing: Partial<Drawing> & Pick<Drawing, 'tool'>, more: Partial<Tool> = {}): Tool => ({
  type: 'tool',
  at: '2026-12-29T08:00:00Z',
  toolCallId: 'c1',
  toolName: `mcp__loop-now-drawings__${drawing.tool}`,
  state: 'succeeded',
  endedAt: '2026-12-29T08:00:01Z',
  durationMs: 1000,
  drawing: { drawingId: id, name: 'Sign-in flow', count: null, ...drawing },
  ...more,
})
const step = (entry: Tool, ended = true) =>
  buildSteps(null, [entry, ...(ended ? [{ type: 'ended', at: '2026-12-29T08:01:00Z', status: 'completed', endReason: null, errorCode: null } as Schemas['TimelineEntry']] : [])], runtimeName)[0]!

describe('a drawing tool in the record of a reply', () => {
  it.each([
    [{ tool: 'add_elements', count: 8 }, 'Drawing · Sign-in flow, added 8 things'],
    [{ tool: 'add_mermaid', count: 1 }, 'Drawing · Sign-in flow, added 1 thing'],
    [{ tool: 'update_elements', count: 2 }, 'Drawing · Sign-in flow, changed 2 things'],
    [{ tool: 'delete_elements', count: 0 }, 'Drawing · Sign-in flow, deleted 0 things'],
    [{ tool: 'create_drawing', count: 3 }, 'Drawing · Sign-in flow, new, with 3 things'],
    [{ tool: 'create_drawing', count: 0 }, 'Drawing · Sign-in flow, new'],
    [{ tool: 'get_drawing' }, 'Drawing · Sign-in flow, read it'],
    [{ tool: 'rename_drawing' }, 'Drawing · Sign-in flow, given this name'],
    [{ tool: 'list_drawings', drawingId: null, name: null }, 'Drawing · looked at the list'],
  ] as [Partial<Drawing> & Pick<Drawing, 'tool'>, string][])('says what %o did', (drawing, label) => {
    expect(step(call(drawing))).toMatchObject({ label, tone: 'ok', field: null, detail: null, target: null })
  })

  it('that failed says what was tried, also when it did not find the drawing', () => {
    expect(step(call({ tool: 'add_elements' }, { state: 'failed' }))).toMatchObject({ label: 'Drawing · Sign-in flow, add to it: did not work', tone: 'fail' })
    expect(step(call({ tool: 'get_image', drawingId: null, name: null }, { state: 'failed' })).label).toBe('Drawing · look at the picture: did not work')
  })

  it('that has not ended says what it is doing; one that never said how it ended does not claim it did it', () => {
    const open = { state: 'started', endedAt: null, durationMs: null } as const
    expect(step(call({ tool: 'add_elements' }, open), false)).toMatchObject({ label: 'Drawing · Sign-in flow, add to it', detail: 'Running' })
    expect(step(call({ tool: 'add_elements' }, open))).toMatchObject({ label: 'Drawing · Sign-in flow, add to it', detail: 'No result' })
  })

  it('shows the picture it gave, called as the drawing', () => {
    const { images } = step(call({ tool: 'get_image' }, { images: [{ id: 'i1', mimeType: 'image/png', width: 800, height: 600 }] }))
    expect(images).toEqual([{ id: 'i1', src: expect.stringContaining('/tool-images/i1'), name: 'Sign-in flow · 800×600' }])
  })

  it('leaves other tools as they are', () => {
    expect(step(call({ tool: 'get_image' }, { drawing: undefined, toolName: 'browser_take_screenshot' })).label).toBe('Tool browser_take_screenshot')
  })
})
