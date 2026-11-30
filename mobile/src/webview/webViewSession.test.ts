import { requireOptionalNativeModule } from 'expo-modules-core'
import { clearWebViewSessionData, WEBVIEW_SESSION_MODULE_NAME } from './webViewSession'

jest.mock('expo-modules-core', () => ({
  requireOptionalNativeModule: jest.fn(),
}))

const mockRequireOptional = requireOptionalNativeModule as jest.Mock

describe('clearWebViewSessionData', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('calls LoopNowWebViewSession.clearAllAsync when the native module is present', async () => {
    const clearAllAsync = jest.fn(async () => {})
    mockRequireOptional.mockReturnValue({ clearAllAsync })

    await clearWebViewSessionData()

    expect(mockRequireOptional).toHaveBeenCalledWith(WEBVIEW_SESSION_MODULE_NAME)
    expect(clearAllAsync).toHaveBeenCalledTimes(1)
  })

  it('resolves cleanly when the native module is unavailable (e.g. Jest/Node)', async () => {
    mockRequireOptional.mockReturnValue(null)
    await expect(clearWebViewSessionData()).resolves.toBeUndefined()
  })

  it('propagates native clearing failures so callers can handle or log them', async () => {
    const clearAllAsync = jest.fn(async () => {
      throw new Error('flush failed')
    })
    mockRequireOptional.mockReturnValue({ clearAllAsync })

    await expect(clearWebViewSessionData()).rejects.toThrow('flush failed')
  })
})
