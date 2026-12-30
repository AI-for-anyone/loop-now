export function swallowNextClick() {
  const swallow = (event: MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
  }
  window.addEventListener('click', swallow, { capture: true, once: true })
  // The click of this release, if any, is dispatched before timers run.
  window.setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0)
}

export function swallowClickOfRelease(pointerId: number) {
  const done = () => {
    window.removeEventListener('pointerup', onUp, true)
    window.removeEventListener('pointercancel', onCancel, true)
    window.removeEventListener('pointerdown', done, true)
  }
  const onUp = (up: PointerEvent) => {
    if (up.pointerId !== pointerId) return
    done()
    swallowNextClick()
  }
  const onCancel = (cancel: PointerEvent) => {
    if (cancel.pointerId === pointerId) done()
  }
  window.addEventListener('pointerup', onUp, true)
  window.addEventListener('pointercancel', onCancel, true)
  // A new press means the release was missed (let go outside the window): its click is wanted.
  window.addEventListener('pointerdown', done, true)
}
