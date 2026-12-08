import { describe, expect, it } from 'vitest'
import { readFirstRunDone } from './done-marker'

const line = '<!-- loop-now:first-run-done project="hello-world" page="index.html" task="12" -->'

describe("The line that ends the Guide's last reply of the first run", () => {
  it('is taken out of the text and says the project, the page and the task', () => {
    const { text, done } = readFirstRunDone(`Done: lead wrote the page.\n\nYour first project works. Things to try next:\n\n${line}\n`)
    expect(text).toBe('Done: lead wrote the page.\n\nYour first project works. Things to try next:')
    expect(done).toEqual({ project: 'hello-world', page: 'index.html', task: 12 })
  })

  it('works without a task number, with the attributes in any order and spread over lines', () => {
    const { done } = readFirstRunDone('Done.\n<!--  loop-now:first-run-done\n  page="site/index.html"\n  project="My project" -->')
    expect(done).toEqual({ project: 'My project', page: 'site/index.html', task: null })
  })

  it('leaves a reply without it as it is', () => {
    const reply = 'Here is a comment: <!-- not ours -->\n\nAnd **bold** text.'
    expect(readFirstRunDone(reply)).toEqual({ text: reply, done: null })
  })

  it('is taken out but ignored without a project, or with a page outside the project folder', () => {
    for (const bad of ['<!-- loop-now:first-run-done page="index.html" -->', '<!-- loop-now:first-run-done project="p" page="../secret.html" -->', '<!-- loop-now:first-run-done project="p" page="/etc/passwd" -->']) {
      expect(readFirstRunDone(`Done.\n\n${bad}`)).toEqual({ text: 'Done.', done: null })
    }
  })

  it('while the reply is still coming in, never shows a line that is not finished yet', () => {
    expect(readFirstRunDone('Things to try next:\n\n<!-- loop-now:first-run-do', true).text).toBe('Things to try next:')
    expect(readFirstRunDone('Things to try next:\n\n<!-- loop-now:first-run-done project="hello', true).text).toBe('Things to try next:')
    expect(readFirstRunDone('Things to try next:\n\n<!-', true).text).toBe('Things to try next:')
    // Another comment is left alone.
    expect(readFirstRunDone('Look: <!-- a note', true).text).toBe('Look: <!-- a note')
  })
})
