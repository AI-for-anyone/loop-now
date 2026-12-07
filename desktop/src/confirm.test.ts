import assert from 'node:assert/strict'
import { test } from 'node:test'
import { channelRequest, confirmHandler, parseConfirmRequest, type ConfirmRequest } from './confirm'

const device = '01a24f88-fb19-7101-99e3-a0b8a8187f2d'

test('Only the two changes, with a device that is named safely', () => {
  assert.deepEqual(parseConfirmRequest({ action: 'enable_terminal', deviceId: device }), { action: 'enable_terminal' })
  assert.deepEqual(parseConfirmRequest({ action: 'allow_device_terminal', deviceId: device.toUpperCase(), deviceName: '  Pixel · App ' }), {
    action: 'allow_device_terminal',
    deviceId: device,
    deviceName: 'Pixel · App',
  })
  for (const bad of [
    undefined,
    'enable_terminal',
    { action: 'delete_everything' },
    { action: 'allow_device_terminal', deviceName: 'Pixel' },
    { action: 'allow_device_terminal', deviceId: 'not-a-uuid', deviceName: 'Pixel' },
    { action: 'allow_device_terminal', deviceId: device },
    { action: 'allow_device_terminal', deviceId: device, deviceName: '   ' },
    { action: 'allow_device_terminal', deviceId: device, deviceName: 'x'.repeat(65) },
    { action: 'allow_device_terminal', deviceId: device, deviceName: 'Mac‮enohp' },
    { action: 'allow_device_terminal', deviceId: device, deviceName: 'two\nlines' },
  ]) {
    assert.equal(parseConfirmRequest(bad), undefined, JSON.stringify(bad))
  }
})

test('The channel request names the action and, for a device, its id only', () => {
  assert.deepEqual(channelRequest({ action: 'enable_terminal' }), { type: 'confirmation', action: 'enable_terminal' })
  assert.deepEqual(channelRequest({ action: 'allow_device_terminal', deviceId: device, deviceName: 'Pixel' }), {
    type: 'confirmation',
    action: 'allow_device_terminal',
    deviceId: device,
  })
})

type Event = { trusted: boolean }

const make = (o: { prompt?: (reason: string) => Promise<void>; ask?: (r: ConfirmRequest) => Promise<string | undefined> } = {}) => {
  const asked: ConfirmRequest[] = []
  const reasons: string[] = []
  const handler = confirmHandler<Event>({
    trusted: (e) => e.trusted,
    prompt:
      'prompt' in o
        ? o.prompt
        : async (reason) => {
            reasons.push(reason)
          },
    reason: (r) => (r.action === 'enable_terminal' ? 'turn on the terminal' : `allow ${r.deviceName}`),
    ask:
      o.ask ??
      (async (r) => {
        asked.push(r)
        return 'token-1'
      }),
  })
  return { handler, asked, reasons }
}

test('The person passes the prompt, then the server gives the confirmation', async () => {
  const { handler, asked, reasons } = make()
  assert.deepEqual(await handler({ trusted: true }, { action: 'enable_terminal' }), { confirmation: 'token-1' })
  assert.deepEqual(reasons, ['turn on the terminal'])
  assert.deepEqual(asked, [{ action: 'enable_terminal' }])
  await handler({ trusted: true }, { action: 'allow_device_terminal', deviceId: device, deviceName: 'Pixel' })
  assert.equal(reasons[1], 'allow Pixel')
})

test('A call from anything but the console page, or a malformed one, shows no prompt', async () => {
  const { handler, reasons, asked } = make()
  await assert.rejects(handler({ trusted: false }, { action: 'enable_terminal' }), /console page/)
  await assert.rejects(handler({ trusted: true }, { action: 'other' }), /malformed/)
  assert.deepEqual(reasons, [])
  assert.deepEqual(asked, [])
})

test('Cancelling the prompt asks the server for nothing', async () => {
  const { handler, asked } = make({
    prompt: async () => {
      throw new Error('User canceled')
    },
  })
  assert.deepEqual(await handler({ trusted: true }, { action: 'enable_terminal' }), { error: 'cancelled' })
  assert.deepEqual(asked, [])
})

test('No prompt on this system, no channel, a server that fails, and one prompt at a time', async () => {
  assert.deepEqual(await make({ prompt: undefined }).handler({ trusted: true }, { action: 'enable_terminal' }), { error: 'unavailable' })
  assert.deepEqual(await make({ ask: async () => undefined }).handler({ trusted: true }, { action: 'enable_terminal' }), { error: 'unavailable' })
  assert.deepEqual(
    await make({
      ask: async () => {
        throw new Error('the server did not answer')
      },
    }).handler({ trusted: true }, { action: 'enable_terminal' }),
    { error: 'failed' },
  )
  let release = () => {}
  const { handler } = make({ prompt: () => new Promise<void>((resolve) => (release = resolve)) })
  const first = handler({ trusted: true }, { action: 'enable_terminal' })
  assert.deepEqual(await handler({ trusted: true }, { action: 'enable_terminal' }), { error: 'busy' })
  release()
  assert.deepEqual(await first, { confirmation: 'token-1' })
})
