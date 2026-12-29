import { render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { defaultProject } from '@/test/api'
import { makeDrawing } from '@/test/drawings'
import { DrawingRows, PhoneDrawingRows } from './lazy'

vi.mock('./load-parts', () => ({ loadParts: () => new Promise(() => {}) }))

describe('the drawings of a project while their code still loads', () => {
  const rows = (count: number, open: boolean) => ({ project: defaultProject, drawings: Array.from({ length: count }, (_, index) => makeDrawing({ name: `Plan ${index}` })), open, onOpenChange: () => {} })
  const computer = (count: number, open: boolean) => <DrawingRows {...rows(count, open)} last={false} reachable onCreate={() => {}} />
  const phone = (count: number, open: boolean) => <PhoneDrawingRows {...rows(count, open)} />
  const height = (element: ReturnType<typeof computer>) => render(element).container.querySelector<HTMLElement>('[style]')?.style.height

  // A line, then up to five drawings and the row for the rest: 32 px each, on a phone 44 px with 2 px between them.
  it.each([
    ['none', 0, true, undefined, undefined],
    ['folded', 3, false, '32px', '44px'],
    ['one', 1, true, '64px', '90px'],
    ['five', 5, true, '192px', '274px'],
    ['forty', 40, true, '224px', '320px'],
  ])('have the place they will need: %s', (_, count, open, onComputer, onPhone) => {
    expect(height(computer(count, open))).toBe(onComputer)
    expect(height(phone(count, open))).toBe(onPhone)
  })
})
