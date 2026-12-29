import { afterEach, beforeEach, expect, it } from 'vitest'
import { keepFocus } from './focus'

const frames = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))))
const press = (element: Element) => element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))

let editor: HTMLElement, drawing: HTMLElement, field: HTMLInputElement, message: HTMLTextAreaElement, stop: () => void

beforeEach(() => {
  document.body.innerHTML = `
    <div id="editor"><div class="excalidraw" tabindex="0"><input /></div></div>
    <textarea></textarea>
    <div class="excalidraw excalidraw-modal-container"><div class="Modal__content" tabindex="0"><button>Close</button></div></div>`
  editor = document.querySelector('#editor')!
  drawing = document.querySelector('#editor .excalidraw')!
  field = document.querySelector('input')!
  message = document.querySelector('textarea')!
  stop = keepFocus(editor)
})

afterEach(() => stop())

it('goes back to the drawing when a key closed what had it, also one that nobody else hears', async () => {
  document.querySelector('.excalidraw-modal-container')!.remove()
  const close = (event: KeyboardEvent) => {
    event.stopImmediatePropagation()
    field.remove()
  }
  document.addEventListener('keydown', close, { capture: true, once: true })
  field.focus()
  press(field)
  await frames()
  expect(drawing).toHaveFocus()
})

it('goes back when a window of the editor was closed with a click', async () => {
  const button = document.querySelector('button')!
  button.addEventListener('click', () => document.querySelector('.excalidraw-modal-container')!.remove())
  button.focus()
  button.click()
  await frames()
  expect(drawing).toHaveFocus()
})

it('goes to a window of the editor that opened without it, so that Escape closes the window', async () => {
  field.focus()
  press(field)
  field.remove()
  await frames()
  expect(document.querySelector('.Modal__content')).toHaveFocus()
})

it('leaves the drawing for a window that opened over it: a key would change what is behind the window', async () => {
  drawing.focus()
  press(drawing)
  await frames()
  expect(document.querySelector('.Modal__content')).toHaveFocus()
  const button = document.querySelector('button')!
  button.focus()
  press(button)
  await frames()
  expect(button).toHaveFocus()
})

it('stays where the person is: in a field of the editor, or in their message', async () => {
  document.querySelector('.excalidraw-modal-container')!.remove()
  field.focus()
  press(field)
  await frames()
  expect(field).toHaveFocus()
  press(field)
  message.focus()
  field.remove()
  await frames()
  expect(message).toHaveFocus()
})

it('does not come for what happens beside the editor, or after it', async () => {
  press(document.body)
  message.click()
  await frames()
  expect(document.body).toHaveFocus()
  stop()
  field.focus()
  press(field)
  field.remove()
  await frames()
  expect(document.body).toHaveFocus()
})
