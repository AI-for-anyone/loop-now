import type { DrawingElement } from './session'

const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

// The task a piece of a card belongs to. Any program can write into an element, so what stands there is not taken on trust.
function taskOf({ customData, isDeleted }: DrawingElement): string | null {
  const task = isDeleted ? undefined : customData?.loopNow?.task
  return typeof task === 'string' && ID.test(task) ? task : null
}

// The one task whose card is chosen, alone or with things that belong to no task.
export function taskOfChosen(elements: readonly DrawingElement[], chosen: Readonly<Record<string, boolean>>): string | null {
  const tasks = new Set(elements.flatMap((element) => (chosen[element.id] ? (taskOf(element) ?? []) : [])))
  return tasks.size === 1 ? [...tasks][0]! : null
}

// The task whose card is at a place of the drawing.
export function taskAt(elements: readonly DrawingElement[], { x, y }: { x: number; y: number }): string | null {
  const within = (from: unknown, size: unknown, at: number) => typeof from === 'number' && typeof size === 'number' && at >= from && at <= from + size
  const card = elements.findLast((element) => taskOf(element) !== null && within(element.x, element.width, x) && within(element.y, element.height, y))
  return card ? taskOf(card) : null
}
