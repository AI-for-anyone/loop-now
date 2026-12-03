// The question before "Restart and Update", asked by the console page in the window rather than a native dialog (see question.ts).
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { PageQuestions, questionChannel } from './question'

const question = { message: 'Restart and update to version 0.4.0?', detail: '1 Agent is working.', cancel: 'Cancel', confirm: 'Restart and Update' }

function page() {
  const sent: Array<[string, unknown]> = []
  const questions = new PageQuestions((channel, value) => sent.push([channel, value]))
  return { questions, sent }
}

describe('Asking in the console page', () => {
  test('Asks only while the page listens', () => {
    const { questions } = page()
    assert.equal(questions.canAsk, false)
    questions.setListening(true)
    assert.equal(questions.canAsk, true)
    questions.setListening(false)
    assert.equal(questions.canAsk, false)
  })

  test("Sends the question with an id and resolves to the page's answer; only a true answer restarts", async () => {
    const { questions, sent } = page()
    questions.setListening(true)
    const first = questions.ask(question)
    assert.deepEqual(sent, [[questionChannel, { id: 'q1', ...question }]])
    questions.answer('q1', true)
    assert.equal(await first, true)
    const second = questions.ask(question)
    questions.answer('q2', 'yes')
    assert.equal(await second, false)
  })

  test('An answer to another or an already answered question changes nothing', async () => {
    const { questions } = page()
    questions.setListening(true)
    const asked = questions.ask(question)
    questions.answer('q9', true)
    questions.answer(42, true)
    questions.answer('q1', false)
    questions.answer('q1', true)
    assert.equal(await asked, false)
  })

  test('A question the page can no longer answer counts as Cancel, and the page is told to close it', async () => {
    const { questions, sent } = page()
    questions.setListening(true)
    const unmounted = questions.ask(question)
    questions.setListening(false)
    assert.equal(await unmounted, false)
    assert.deepEqual(sent.at(-1), [questionChannel, { id: 'q1', closed: true }])

    questions.setListening(true)
    const reloaded = questions.ask(question)
    questions.pageGone()
    assert.equal(await reloaded, false)
    assert.equal(questions.canAsk, false)
    assert.deepEqual(sent.at(-1), [questionChannel, { id: 'q2', closed: true }])
  })
})
