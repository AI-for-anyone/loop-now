import { Platform } from 'react-native'
import { fireEvent, render } from '@testing-library/react-native'
import { enUS } from '../i18n/en-US'
import { defaultNotificationPreferences } from '../notifications/preferencesStore'
import { SettingsScreen } from './SettingsScreen'

describe('SettingsScreen', () => {
  it('shows account, app version, computers link, and triggers sign-out', async () => {
    const onBack = jest.fn()
    const onOpenComputers = jest.fn()
    const onSignOut = jest.fn()

    const { getByTestId, getByText } = await render(
      <SettingsScreen
        accountLabel="alex@example.com"
        signingOut={false}
        onBack={onBack}
        onOpenComputers={onOpenComputers}
        onSignOut={onSignOut}
      />,
    )

    expect(getByText('alex@example.com')).toBeTruthy()
    expect(getByTestId('settings-version-value')).toBeTruthy()

    await fireEvent.press(getByTestId('settings-computers-link'))
    expect(onOpenComputers).toHaveBeenCalledTimes(1)

    await fireEvent.press(getByTestId('settings-signout-button'))
    expect(onSignOut).toHaveBeenCalledTimes(1)

    await fireEvent.press(getByTestId('settings-back-button'))
    expect(onBack).toHaveBeenCalledTimes(1)
  })

  it('shows master and per-kind notification switches, permission denied hint, and system settings link', async () => {
    const onToggleNotifications = jest.fn()
    const onToggleNotificationKind = jest.fn()
    const onOpenSystemNotificationSettings = jest.fn()

    const { getByTestId } = await render(
      <SettingsScreen
        accountLabel="alex@example.com"
        signingOut={false}
        notificationsSupported
        notificationPermission="denied"
        notificationPrefs={defaultNotificationPreferences()}
        notificationError="Sync failed"
        onBack={jest.fn()}
        onOpenComputers={jest.fn()}
        onSignOut={jest.fn()}
        onToggleNotifications={onToggleNotifications}
        onToggleNotificationKind={onToggleNotificationKind}
        onOpenSystemNotificationSettings={onOpenSystemNotificationSettings}
      />,
    )

    expect(getByTestId('settings-notifications-denied-notice')).toBeTruthy()
    expect(getByTestId('settings-notifications-error')).toBeTruthy()
    expect(getByTestId('settings-kind-approval_requested').props.value).toBe(true)
    expect(getByTestId('settings-kind-reply_finished').props.value).toBe(false)

    await fireEvent(getByTestId('settings-notifications-toggle'), 'valueChange', false)
    expect(onToggleNotifications).toHaveBeenCalledWith(false)

    await fireEvent(getByTestId('settings-kind-reply_finished'), 'valueChange', true)
    expect(onToggleNotificationKind).toHaveBeenCalledWith('reply_finished', true)

    await fireEvent.press(getByTestId('settings-android-notifications-link'))
    expect(onOpenSystemNotificationSettings).toHaveBeenCalledTimes(1)
  })
  it.each([
    ['ios', enUS.settings.notificationsPrivacyNoteIos, enUS.settings.systemSettingsLink, enUS.settings.iosSettingsHint],
    ['android', enUS.settings.notificationsPrivacyNote, enUS.settings.androidSettingsLink, enUS.settings.androidSettingsHint],
  ])('offers notifications on %s with its own push service and settings wording', async (os, note, link, hint) => {
    const originalOs = Platform.OS
    Object.defineProperty(Platform, 'OS', { value: os, configurable: true })
    try {
      const { getByTestId, getByText, queryByText } = await render(
        <SettingsScreen
          accountLabel="alex@example.com"
          signingOut={false}
          onBack={jest.fn()}
          onOpenComputers={jest.fn()}
          onSignOut={jest.fn()}
          onToggleNotifications={jest.fn()}
        />,
      )

      // The native switch takes `disabled` on iOS and `enabled` on Android.
      const toggle = getByTestId('settings-notifications-toggle')
      expect(toggle.props.disabled === true || toggle.props.enabled === false).toBe(false)
      expect(getByText(note)).toBeTruthy()
      expect(getByText(link)).toBeTruthy()
      expect(getByText(hint)).toBeTruthy()
      expect(queryByText(enUS.settings.notificationsUnsupported)).toBeNull()
    } finally {
      Object.defineProperty(Platform, 'OS', { value: originalOs, configurable: true })
    }
  })
})
