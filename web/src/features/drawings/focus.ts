// A drawing hears its keys (⌘Z, arrows, Delete) only while it has the focus.
export const focusDrawing = (within: ParentNode | null) => within?.querySelector<HTMLElement>('.excalidraw')?.focus({ preventScroll: true })

// A menu, a window or a field of the editor that is closed takes the focus with it, and then nobody hears the next key. While this is on, the
// drawing gets it back after a key or a click in the editor. A window that is open has it instead: what is pressed would otherwise change the
// drawing behind the window. A focus that is anywhere else, as in the message box, stays there.
export function keepFocus(editor: HTMLElement): () => void {
  const onUse = ({ target }: Event) => {
    // Its windows stand beside the page.
    if (!(target instanceof Element) || !(editor.contains(target) || target.closest('.excalidraw-modal-container'))) return
    // What was closed is gone with the next frame or the one after it.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const { activeElement, body } = document
        const open = document.querySelector<HTMLElement>('.excalidraw-modal-container .Modal__content')
        if (activeElement !== body && !(open && editor.contains(activeElement))) return
        if (open) open.focus({ preventScroll: true })
        else focusDrawing(editor)
      }),
    )
  }
  // At the window, before all others: the editor stops some keys on their way.
  window.addEventListener('keydown', onUse, true)
  window.addEventListener('click', onUse, true)
  return () => {
    window.removeEventListener('keydown', onUse, true)
    window.removeEventListener('click', onUse, true)
  }
}
