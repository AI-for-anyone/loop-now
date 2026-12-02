import assert from 'node:assert/strict'
import { test } from 'node:test'
import { captureIfFront, notFront } from '../src/capture.ts'

const shot = () => Promise.resolve('jpeg')

test('a capture of the tab in front the whole time is kept', async () => {
  assert.equal(await captureIfFront(() => Promise.resolve(true), () => false, shot), 'jpeg')
})

test('a tab that is not in front before the capture is not captured', async () => {
  let captured = false
  await assert.rejects(
    captureIfFront(() => Promise.resolve(false), () => false, () => ((captured = true), shot())),
    { message: notFront },
  )
  assert.equal(captured, false)
})

test('another tab coming to the front during the capture throws the picture away', async () => {
  let switched = false
  await assert.rejects(
    captureIfFront(() => Promise.resolve(true), () => switched, () => ((switched = true), shot())),
    { message: notFront },
  )
})

test('a tab no longer in front after the capture throws the picture away, even if no switch was seen', async () => {
  let calls = 0
  await assert.rejects(
    captureIfFront(() => Promise.resolve(++calls === 1), () => false, shot),
    { message: notFront },
  )
  assert.equal(calls, 2)
})
