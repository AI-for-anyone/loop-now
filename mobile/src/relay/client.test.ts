import { createRelayClient, DELETE_ACCOUNT_MAX_ATTEMPTS, deleteAccountRetryDelayMs } from './client'
import { formatDeviceName, sanitizeDeviceSegment } from './deviceName'
import { RelayApiError } from './types'

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })
}

describe('deviceName formatting', () => {
  it('formats standard phone model names with middle dot suffix', () => {
    expect(formatDeviceName('Pixel 9')).toBe('Pixel 9 · Loop Now app')
  })

  it('strips control characters, line separators, and bidi overrides', () => {
    expect(sanitizeDeviceSegment('Pixel\u0007\u202e\u2028Pro\t9\u2066')).toBe('Pixel Pro 9')
    expect(formatDeviceName('Pixel\u0000\u202ePro')).toBe('Pixel Pro · Loop Now app')
  })

  it('clamps long model names so the full deviceName stays within 64 code points', () => {
    const longModel = 'A'.repeat(90)
    const formatted = formatDeviceName(longModel)
    expect(Array.from(formatted).length).toBeLessThanOrEqual(64)
    expect(formatted.endsWith(' · Loop Now app')).toBe(true)
  })

  it('falls back cleanly when model name is missing or blank', () => {
    expect(formatDeviceName(null)).toBe('Loop Now app')
    expect(formatDeviceName(undefined)).toBe('Loop Now app')
    expect(formatDeviceName('   \u0000  ')).toBe('Loop Now app')
  })
})

describe('relay client', () => {
  it('lists hosts from GET /v1/app/hosts with Clerk bearer token', async () => {
    const fetchMock = jest.fn(async () =>
      jsonResponse(200, {
        hosts: [
          {
            id: 'host-1',
            name: 'Studio Mac',
            hostname: 'studio.loop-now.app',
            url: 'https://studio.loop-now.app',
            online: true,
            lastSeenAt: '2026-11-30T06:00:00.000Z',
          },
          {
            id: 'host-2',
            name: null,
            hostname: 'mini.loop-now.app',
            url: 'https://mini.loop-now.app',
            online: false,
            lastSeenAt: null,
          },
        ],
      }),
    )

    const getToken = jest.fn(async () => 'tok-1')
    const client = createRelayClient({
      baseUrl: 'https://relay.loop-now.app/',
      getToken,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    const hosts = await client.listHosts()
    expect(hosts).toHaveLength(2)
    expect(hosts[0]?.name).toBe('Studio Mac')
    expect(hosts[1]?.name).toBeNull()
    expect(fetchMock).toHaveBeenCalledWith(
      'https://relay.loop-now.app/v1/app/hosts',
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({
          Authorization: 'Bearer tok-1',
          Accept: 'application/json',
        }),
      }),
    )
  })

  it('opens a host via POST /v1/app/open/{hostId} with deviceName body', async () => {
    const fetchMock = jest.fn(async () =>
      jsonResponse(200, { redirectTo: 'https://studio.loop-now.app/pair#secret-code' }),
    )
    const client = createRelayClient({
      getToken: async () => 'tok-open',
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    const result = await client.openHost('host/1', { deviceName: 'Pixel 9 · Loop Now app' })
    expect(result).toEqual({ redirectTo: 'https://studio.loop-now.app/pair#secret-code' })
    expect(fetchMock).toHaveBeenCalledWith(
      'https://relay.loop-now.app/v1/app/open/host%2F1',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'Bearer tok-open',
          'Content-Type': 'application/json',
        }),
        body: JSON.stringify({ deviceName: 'Pixel 9 · Loop Now app' }),
      }),
    )
  })

  it('retries once with skipCache token on 401 unauthorized and succeeds', async () => {
    const getToken = jest
      .fn<Promise<string | null>, [{ skipCache?: boolean }?]>()
      .mockResolvedValueOnce('stale-tok')
      .mockResolvedValueOnce('fresh-tok')
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(401, { error: { code: 'unauthorized', message: 'Expired' } }))
      .mockResolvedValueOnce(jsonResponse(200, { hosts: [] }))
    const onUnauthorized = jest.fn()

    const client = createRelayClient({
      getToken,
      fetchImpl: fetchMock as unknown as typeof fetch,
      onUnauthorized,
    })

    const hosts = await client.listHosts()
    expect(hosts).toEqual([])
    expect(getToken).toHaveBeenNthCalledWith(1, { skipCache: false })
    expect(getToken).toHaveBeenNthCalledWith(2, { skipCache: true })
    expect(onUnauthorized).not.toHaveBeenCalled()
  })

  it('notifies onUnauthorized and throws when retry also returns 401', async () => {
    const getToken = jest.fn(async () => 'bad-tok')
    const fetchMock = jest
      .fn()
      .mockResolvedValue(jsonResponse(401, { error: { code: 'unauthorized', message: 'Invalid token' } }))
    const onUnauthorized = jest.fn()

    const client = createRelayClient({
      getToken,
      fetchImpl: fetchMock as unknown as typeof fetch,
      onUnauthorized,
    })

    await expect(client.listHosts()).rejects.toMatchObject({
      name: 'RelayApiError',
      status: 401,
      code: 'unauthorized',
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(onUnauthorized).toHaveBeenCalledTimes(1)
  })

  it.each([
    [404, 'not_found'],
    [409, 'host_offline'],
    [502, 'host_refused'],
    [502, 'host_outdated'],
    [504, 'host_timeout'],
    [503, 'not_configured'],
    [500, 'internal_error'],
  ] as const)('maps HTTP %i %s error cleanly', async (status, code) => {
    const fetchMock = jest.fn(async () =>
      jsonResponse(status, { error: { code, message: 'Server message', hostStatus: 500 } }),
    )
    const client = createRelayClient({
      getToken: async () => 'tok',
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    try {
      await client.openHost('host-1')
      throw new Error('Expected openHost to reject')
    } catch (err) {
      expect(err).toBeInstanceOf(RelayApiError)
      const apiErr = err as RelayApiError
      expect(apiErr.status).toBe(status)
      expect(apiErr.code).toBe(code)
      expect(apiErr.serverMessage).toBe('Server message')
    }
  })

  it('maps network errors to unreachable', async () => {
    const fetchMock = jest.fn(async () => {
      throw new TypeError('Network request failed')
    })
    const client = createRelayClient({
      getToken: async () => 'tok',
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    await expect(client.listHosts()).rejects.toMatchObject({
      status: 0,
      code: 'unreachable',
    })
  })

  it('registers a push token via POST /v1/app/push-tokens with sanitized metadata, locale, and kinds', async () => {
    const fetchMock = jest.fn(async () =>
      jsonResponse(201, {
        pushToken: {
          platform: 'android',
          deviceName: 'Pixel 9 · Loop Now app',
          appVersion: '0.1.0',
          locale: 'zh-CN',
          kinds: ['approval_requested', 'question_asked'],
          createdAt: '2026-11-30T12:00:00.000Z',
          updatedAt: '2026-11-30T12:00:00.000Z',
        },
      }),
    )
    const client = createRelayClient({
      getToken: async () => 'tok-push',
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    const result = await client.registerPushToken({
      platform: 'android',
      token: 'fcm-token-1234567890abcdef',
      deviceName: 'Pixel\u0007 9 · Loop Now app',
      appVersion: '0.1.0',
      locale: 'zh-CN',
      kinds: ['approval_requested', 'question_asked', 'approval_requested'],
    })

    expect(result.locale).toBe('zh-CN')
    expect(result.kinds).toEqual(['approval_requested', 'question_asked'])
    expect(fetchMock).toHaveBeenCalledWith(
      'https://relay.loop-now.app/v1/app/push-tokens',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'Bearer tok-push',
          'Content-Type': 'application/json',
        }),
        body: JSON.stringify({
          platform: 'android',
          token: 'fcm-token-1234567890abcdef',
          deviceName: 'Pixel 9 · Loop Now app',
          appVersion: '0.1.0',
          locale: 'zh-CN',
          kinds: ['approval_requested', 'question_asked'],
        }),
      }),
    )
  })

  it('sends an empty kinds array explicitly when all kinds are disabled', async () => {
    const fetchMock = jest.fn(async () =>
      jsonResponse(200, {
        pushToken: {
          platform: 'android',
          deviceName: null,
          appVersion: null,
          locale: 'en',
          kinds: [],
          createdAt: '2026-11-30T12:00:00.000Z',
          updatedAt: '2026-11-30T12:01:00.000Z',
        },
      }),
    )
    const client = createRelayClient({
      getToken: async () => 'tok-push',
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    const result = await client.registerPushToken({
      platform: 'android',
      token: 'fcm-token-1234567890abcdef',
      kinds: [],
    })
    expect(result.kinds).toEqual([])
    expect(fetchMock).toHaveBeenCalledWith(
      'https://relay.loop-now.app/v1/app/push-tokens',
      expect.objectContaining({
        body: JSON.stringify({
          platform: 'android',
          token: 'fcm-token-1234567890abcdef',
          kinds: [],
        }),
      }),
    )
  })

  it('registers an iOS APNs token with its environment', async () => {
    const fetchMock = jest.fn(async () =>
      jsonResponse(201, {
        pushToken: {
          platform: 'ios',
          environment: 'sandbox',
          deviceName: 'iPhone 17 · Loop Now app',
          appVersion: '0.1.0',
          locale: 'en',
          kinds: ['approval_requested'],
          createdAt: '2026-12-01T12:00:00.000Z',
          updatedAt: '2026-12-01T12:00:00.000Z',
        },
      }),
    )
    const client = createRelayClient({
      getToken: async () => 'tok-ios',
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    const result = await client.registerPushToken({
      platform: 'ios',
      token: 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90',
      environment: 'sandbox',
      deviceName: 'iPhone 17 · Loop Now app',
      kinds: ['approval_requested'],
    })

    expect(result.platform).toBe('ios')
    expect(result.environment).toBe('sandbox')
    expect(fetchMock).toHaveBeenCalledWith(
      'https://relay.loop-now.app/v1/app/push-tokens',
      expect.objectContaining({
        body: JSON.stringify({
          platform: 'ios',
          token: 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90',
          environment: 'sandbox',
          deviceName: 'iPhone 17 · Loop Now app',
          kinds: ['approval_requested'],
        }),
      }),
    )
  })

  it('never sends an environment for Android tokens', async () => {
    const fetchMock = jest.fn(async () =>
      jsonResponse(200, {
        pushToken: {
          platform: 'android',
          deviceName: null,
          appVersion: null,
          locale: 'en',
          kinds: [],
          createdAt: '2026-11-30T12:00:00.000Z',
          updatedAt: '2026-11-30T12:00:00.000Z',
        },
      }),
    )
    const client = createRelayClient({
      getToken: async () => 'tok-android',
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    const result = await client.registerPushToken({
      platform: 'android',
      token: 'fcm-token-1234567890abcdef',
      environment: 'production',
      kinds: [],
    })

    expect(result.environment).toBeNull()
    expect(fetchMock).toHaveBeenCalledWith(
      'https://relay.loop-now.app/v1/app/push-tokens',
      expect.objectContaining({
        body: JSON.stringify({
          platform: 'android',
          token: 'fcm-token-1234567890abcdef',
          kinds: [],
        }),
      }),
    )
  })

  it('reports the relay refusing iOS tokens as invalid_request', async () => {
    const fetchMock = jest.fn(async () =>
      jsonResponse(400, {
        error: { code: 'invalid_request', message: 'platform must be "android".' },
      }),
    )
    const client = createRelayClient({
      getToken: async () => 'tok-ios',
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    await expect(
      client.registerPushToken({
        platform: 'ios',
        token: 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90',
        environment: 'sandbox',
      }),
    ).rejects.toMatchObject({ status: 400, code: 'invalid_request' })
  })

  it('unregisters a push token via DELETE /v1/app/push-tokens with skipCache and suppresses onUnauthorized when requested', async () => {
    const getToken = jest.fn(async () => 'fresh-signout-tok')
    const fetchMock = jest.fn(async () => new Response(null, { status: 204 }))
    const onUnauthorized = jest.fn()
    const client = createRelayClient({
      getToken,
      fetchImpl: fetchMock as unknown as typeof fetch,
      onUnauthorized,
    })

    await client.unregisterPushToken('fcm-token-1234567890abcdef', {
      skipCache: true,
      suppressUnauthorizedCallback: true,
    })

    expect(getToken).toHaveBeenCalledWith({ skipCache: true })
    expect(fetchMock).toHaveBeenCalledWith(
      'https://relay.loop-now.app/v1/app/push-tokens',
      expect.objectContaining({
        method: 'DELETE',
        headers: expect.objectContaining({
          Authorization: 'Bearer fresh-signout-tok',
          'Content-Type': 'application/json',
        }),
        body: JSON.stringify({ token: 'fcm-token-1234567890abcdef' }),
      }),
    )
    expect(onUnauthorized).not.toHaveBeenCalled()

    // When 401 occurs with suppressUnauthorizedCallback, it rejects without invoking onUnauthorized.
    fetchMock.mockResolvedValueOnce(
      jsonResponse(401, { error: { code: 'unauthorized', message: 'Expired' } }),
    )
    await expect(
      client.unregisterPushToken('fcm-token-1234567890abcdef', {
        skipCache: true,
        suppressUnauthorizedCallback: true,
      }),
    ).rejects.toMatchObject({ status: 401, code: 'unauthorized' })
    expect(onUnauthorized).not.toHaveBeenCalled()
  })
})

describe('relay client: delete the account', () => {
  function errorResponse(status: number, code: string, headers: Record<string, string> = {}): Response {
    return new Response(JSON.stringify({ error: { code, message: code } }), {
      status,
      headers: { 'Content-Type': 'application/json', ...headers },
    })
  }

  it('calls DELETE /v1/app/account with a token fetched right before the call and resolves on 204', async () => {
    const getToken = jest.fn(async () => 'fresh-delete-tok')
    const fetchMock = jest.fn(async () => new Response(null, { status: 204 }))
    const client = createRelayClient({ getToken, fetchImpl: fetchMock as unknown as typeof fetch })

    await expect(client.deleteAccount()).resolves.toBeUndefined()

    expect(getToken).toHaveBeenCalledWith({ skipCache: true })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith(
      'https://relay.loop-now.app/v1/app/account',
      expect.objectContaining({
        method: 'DELETE',
        headers: { Accept: 'application/json', Authorization: 'Bearer fresh-delete-tok' },
        body: undefined,
      }),
    )
  })

  it('waits as Retry-After says while a computer is busy, then succeeds', async () => {
    const sleep = jest.fn(async () => {})
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(errorResponse(409, 'busy', { 'Retry-After': '3' }))
      .mockResolvedValueOnce(errorResponse(409, 'busy', { 'Retry-After': '120' }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
    const client = createRelayClient({
      getToken: async () => 'tok',
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleep,
    })

    await client.deleteAccount()

    expect(fetchMock).toHaveBeenCalledTimes(3)
    // 120 s is more than the app waits in one go: capped at 10 s.
    expect(sleep.mock.calls).toEqual([[3000], [10000]])
  })

  it('backs off on 502 upstream_error and gives up after the last attempt with that error', async () => {
    const sleep = jest.fn(async () => {})
    const fetchMock = jest.fn(async () => errorResponse(502, 'upstream_error'))
    const client = createRelayClient({
      getToken: async () => 'tok',
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleep,
    })

    await expect(client.deleteAccount()).rejects.toMatchObject({ status: 502, code: 'upstream_error' })
    expect(fetchMock).toHaveBeenCalledTimes(DELETE_ACCOUNT_MAX_ATTEMPTS)
    expect(sleep.mock.calls).toEqual([[1000], [2000], [4000]])
  })

  it('does not retry other errors', async () => {
    const sleep = jest.fn(async () => {})
    const fetchMock = jest.fn(async () => errorResponse(503, 'not_configured'))
    const client = createRelayClient({
      getToken: async () => 'tok',
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleep,
    })

    await expect(client.deleteAccount()).rejects.toMatchObject({ status: 503, code: 'not_configured' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(sleep).not.toHaveBeenCalled()
  })

  it.each([200, 202])('refuses a %d: only 204 means the relay deleted the account, and it is not retried', async (status) => {
    const sleep = jest.fn(async () => {})
    const fetchMock = jest.fn(async () => new Response(null, { status }))
    const client = createRelayClient({
      getToken: async () => 'tok',
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleep,
    })

    await expect(client.deleteAccount()).rejects.toMatchObject({ status, code: 'unknown' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(sleep).not.toHaveBeenCalled()
  })

  it('treats a refused fresh token as signed out, without a retry', async () => {
    const onUnauthorized = jest.fn()
    const fetchMock = jest.fn(async () => errorResponse(401, 'unauthorized'))
    const client = createRelayClient({
      getToken: async () => 'tok',
      fetchImpl: fetchMock as unknown as typeof fetch,
      onUnauthorized,
      sleep: async () => {},
    })

    await expect(client.deleteAccount()).rejects.toMatchObject({ status: 401, code: 'unauthorized' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(onUnauthorized).toHaveBeenCalledTimes(1)
  })

  it('computes retry delays from the error alone', () => {
    const busy = new RelayApiError({ status: 409, code: 'busy', retryAfterSeconds: null })
    expect(deleteAccountRetryDelayMs(busy, 1)).toBe(2000)
    expect(deleteAccountRetryDelayMs(new RelayApiError({ status: 409, code: 'busy', retryAfterSeconds: 0 }), 1)).toBe(1000)
    expect(deleteAccountRetryDelayMs(busy, DELETE_ACCOUNT_MAX_ATTEMPTS)).toBeNull()
    expect(deleteAccountRetryDelayMs(new RelayApiError({ status: 0, code: 'unreachable' }), 1)).toBeNull()
    expect(deleteAccountRetryDelayMs(new Error('boom'), 1)).toBeNull()
  })
})
