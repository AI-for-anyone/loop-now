import type { RelayHost } from '../relay/types'
import {
  isAllowedRelayHostname,
  matchNotificationHost,
  parseHostEventNotification,
  parseHostEventNotificationResponse,
  sanitizeNotificationPath,
} from './routing'

const STUDIO_HOST: RelayHost = {
  id: 'host-studio',
  name: 'Studio Mac',
  hostname: 'k3v9q2x7m4tb.loop-now.app',
  url: 'https://k3v9q2x7m4tb.loop-now.app',
  online: true,
  lastSeenAt: '2026-11-30T12:00:00.000Z',
}

const OFFLINE_HOST: RelayHost = {
  id: 'host-mini',
  name: 'Mini',
  hostname: 'mini01.loop-now.app',
  url: 'https://mini01.loop-now.app',
  online: false,
  lastSeenAt: '2026-11-29T12:00:00.000Z',
}

describe('notification routing and validation', () => {
  it('validates relay hostnames strictly', () => {
    expect(isAllowedRelayHostname('k3v9q2x7m4tb.loop-now.app')).toBe(true)
    expect(isAllowedRelayHostname('STUDIO-1.loop-now.app')).toBe(true)
    expect(isAllowedRelayHostname('loop-now.app')).toBe(false)
    expect(isAllowedRelayHostname('a.b.loop-now.app')).toBe(false)
    expect(isAllowedRelayHostname('evil.example.com')).toBe(false)
    expect(isAllowedRelayHostname('k3v9.loop-now.app:8443')).toBe(false)
    expect(isAllowedRelayHostname('k3v9.loop-now.app/evil')).toBe(false)
  })

  it('sanitizes paths while preserving query parameters (?record=) and hash fragments (#run-)', () => {
    expect(sanitizeNotificationPath('/p/loop-now/agents/abc/chat#run-123')).toBe(
      '/p/loop-now/agents/abc/chat#run-123',
    )
    expect(sanitizeNotificationPath('/p/loop-now/tasks/t1?record=n2')).toBe(
      '/p/loop-now/tasks/t1?record=n2',
    )
    expect(sanitizeNotificationPath('/p/%E9%A1%B9%E7%9B%AE/agents/a1/chat')).toBe(
      '/p/%E9%A1%B9%E7%9B%AE/agents/a1/chat',
    )
    expect(sanitizeNotificationPath(null)).toBe('/')
    expect(sanitizeNotificationPath('')).toBe('/')
    expect(sanitizeNotificationPath('//evil.example/path')).toBe('/')
    expect(sanitizeNotificationPath('/\\evil.example/path')).toBe('/')
    expect(sanitizeNotificationPath('https://evil.example/path')).toBe('/')
    expect(sanitizeNotificationPath('javascript:alert(1)')).toBe('/')
    expect(sanitizeNotificationPath('/bad path with spaces')).toBe('/')
    expect(sanitizeNotificationPath('/bad\npath')).toBe('/')
    expect(sanitizeNotificationPath(`/${'a'.repeat(520)}`)).toBe('/')
  })

  it('parses a valid host_event notification response (from FCM data or content.data)', () => {
    const parsed = parseHostEventNotificationResponse({
      actionIdentifier: 'expo.modules.notifications.actions.DEFAULT',
      notification: {
        date: 1796040000000,
        request: {
          identifier: 'msg-1',
          content: {
            title: 'loop-now-backend needs your approval',
            body: 'Run a command · loop-now · Studio Mac',
            data: {
              type: 'host_event',
              hostId: 'host-studio',
              hostname: 'k3v9q2x7m4tb.loop-now.app',
              kind: 'approval_requested',
              path: '/p/loop-now/agents/a1/chat#run-r1',
              count: '1',
              eventId: 'evt-1',
              createdAt: '2026-11-30T12:00:00.000Z',
            },
          },
          trigger: { type: 'push' },
        },
      },
    })

    expect(parsed).toEqual({
      hostId: 'host-studio',
      hostname: 'k3v9q2x7m4tb.loop-now.app',
      kind: 'approval_requested',
      path: '/p/loop-now/agents/a1/chat#run-r1',
      count: 1,
      eventId: 'evt-1',
      createdAt: '2026-11-30T12:00:00.000Z',
      title: 'loop-now-backend needs your approval',
      body: 'Run a command · loop-now · Studio Mac',
      responseKey: 'event:evt-1',
    })
  })

  it('falls back to trigger.remoteMessage.data when content.data is absent', () => {
    const parsed = parseHostEventNotification({
      date: 1796040000000,
      request: {
        identifier: 'msg-2',
        content: { title: null, body: null, data: null },
        trigger: {
          type: 'push',
          remoteMessage: {
            notification: { title: '3 tasks finished', body: 'Studio Mac' },
            data: {
              type: 'host_event',
              hostId: 'host-studio',
              hostname: 'k3v9q2x7m4tb.loop-now.app',
              kind: 'task_finished',
              path: '/',
              count: '3',
            },
          },
        },
      },
    })

    expect(parsed).toMatchObject({
      hostId: 'host-studio',
      hostname: 'k3v9q2x7m4tb.loop-now.app',
      kind: 'task_finished',
      path: '/',
      count: 3,
      eventId: null,
      title: '3 tasks finished',
      body: 'Studio Mac',
    })
  })

  it('reads an iOS APNs payload as the relay sends it: the data under body', () => {
    const data = {
      type: 'host_event',
      hostId: 'host-studio',
      hostname: 'k3v9q2x7m4tb.loop-now.app',
      kind: 'approval_requested',
      path: '/p/loop-now/agents/a1/chat',
      count: '1',
      eventId: 'evt-ios-1',
      createdAt: '2026-12-01T12:00:00.000Z',
    }
    const aps = {
      alert: {
        title: 'loop-now-backend needs your approval',
        body: 'Bash · loop-now · Studio Mac',
      },
      sound: 'default',
      category: 'approvals',
      'thread-id': 'host-studio:approval_requested',
    }
    const expected = {
      hostId: 'host-studio',
      hostname: 'k3v9q2x7m4tb.loop-now.app',
      kind: 'approval_requested',
      path: '/p/loop-now/agents/a1/chat',
      count: 1,
      eventId: 'evt-ios-1',
      title: 'loop-now-backend needs your approval',
      body: 'Bash · loop-now · Studio Mac',
      responseKey: 'event:evt-ios-1',
    }

    // expo-notifications fills content.data from the payload's body key.
    expect(
      parseHostEventNotification({
        date: 1796040000000,
        request: {
          identifier: 'apns-1',
          content: { title: aps.alert.title, body: aps.alert.body, data },
          trigger: { type: 'push', payload: { aps, body: data } },
        },
      }),
    ).toMatchObject(expected)

    // Without content.data the same keys are read from trigger.payload.
    expect(
      parseHostEventNotification({
        date: 1796040000000,
        request: {
          identifier: 'apns-1',
          content: { title: null, body: null, data: {} },
          trigger: { type: 'push', payload: { aps, body: data } },
        },
      }),
    ).toMatchObject(expected)
  })

  it('takes the title from aps.alert and a numeric count on iOS', () => {
    const parsed = parseHostEventNotificationResponse({
      actionIdentifier: 'expo.modules.notifications.actions.DEFAULT',
      notification: {
        request: {
          identifier: 'apns-2',
          content: { title: null, body: null, data: null },
          trigger: {
            type: 'push',
            payload: {
              aps: { alert: { title: '4 tasks finished', body: 'Studio Mac' } },
              type: 'host_event',
              hostId: 'host-studio',
              hostname: 'k3v9q2x7m4tb.loop-now.app',
              kind: 'task_finished',
              path: '/',
              count: 4,
            },
          },
        },
      },
    })

    expect(parsed).toMatchObject({
      kind: 'task_finished',
      count: 4,
      title: '4 tasks finished',
      body: 'Studio Mac',
    })
  })

  it('ignores non-host_event notifications and payloads with invalid hostnames', () => {
    expect(
      parseHostEventNotification({
        request: {
          content: {
            data: {
              type: 'something_else',
              hostId: 'host-studio',
              hostname: 'k3v9q2x7m4tb.loop-now.app',
            },
          },
        },
      }),
    ).toBeNull()

    expect(
      parseHostEventNotification({
        request: {
          content: {
            data: {
              type: 'host_event',
              hostId: 'host-studio',
              hostname: 'phishing.example.com',
              path: '/',
            },
          },
        },
      }),
    ).toBeNull()
  })

  it('matches host_event against the account computers and distinguishes online, offline, and missing', () => {
    expect(
      matchNotificationHost(
        {
          hostId: 'host-studio',
          hostname: 'k3v9q2x7m4tb.loop-now.app',
          path: '/p/demo/tasks/t1?record=n1',
        },
        [STUDIO_HOST, OFFLINE_HOST],
      ),
    ).toEqual({
      status: 'matched',
      host: STUDIO_HOST,
      path: '/p/demo/tasks/t1?record=n1',
    })

    expect(
      matchNotificationHost(
        { hostId: 'host-mini', hostname: 'mini01.loop-now.app', path: '/' },
        [STUDIO_HOST, OFFLINE_HOST],
      ),
    ).toEqual({
      status: 'offline',
      host: OFFLINE_HOST,
      path: '/',
    })

    expect(
      matchNotificationHost(
        { hostId: 'host-other', hostname: 'other.loop-now.app', path: '/' },
        [STUDIO_HOST, OFFLINE_HOST],
      ),
    ).toEqual({ status: 'not_found' })
  })
})
