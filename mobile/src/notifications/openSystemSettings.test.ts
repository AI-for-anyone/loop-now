import { openSystemNotificationSettings } from './openSystemSettings'

describe('openSystemNotificationSettings', () => {
  it('opens Android APP_NOTIFICATION_SETTINGS intent with the package name on Android', async () => {
    const sendIntent = jest.fn(async () => {})
    const openSettings = jest.fn(async () => {})

    await openSystemNotificationSettings({
      platformOS: 'android',
      applicationId: 'app.loopnow.mobile',
      sendIntent,
      openSettings,
    })

    expect(sendIntent).toHaveBeenCalledWith('android.settings.APP_NOTIFICATION_SETTINGS', [
      { key: 'android.provider.extra.APP_PACKAGE', value: 'app.loopnow.mobile' },
    ])
    expect(openSettings).not.toHaveBeenCalled()
  })

  it('falls back to Linking.openSettings if the Android intent fails', async () => {
    const sendIntent = jest.fn(async () => {
      throw new Error('ActivityNotFoundException')
    })
    const openSettings = jest.fn(async () => {})

    await openSystemNotificationSettings({
      platformOS: 'android',
      applicationId: 'app.loopnow.mobile',
      sendIntent,
      openSettings,
    })

    expect(sendIntent).toHaveBeenCalledTimes(1)
    expect(openSettings).toHaveBeenCalledTimes(1)
  })

  it('opens generic app settings outside Android', async () => {
    const sendIntent = jest.fn(async () => {})
    const openSettings = jest.fn(async () => {})

    await openSystemNotificationSettings({
      platformOS: 'ios',
      applicationId: 'app.loopnow.mobile',
      sendIntent,
      openSettings,
    })

    expect(sendIntent).not.toHaveBeenCalled()
    expect(openSettings).toHaveBeenCalledTimes(1)
  })
})
