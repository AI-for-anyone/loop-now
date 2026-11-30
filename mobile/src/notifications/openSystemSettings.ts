import { Linking, Platform } from 'react-native'
import * as Application from 'expo-application'

const FALLBACK_ANDROID_PACKAGE = 'app.loopnow.mobile'

export interface OpenNotificationSettingsDeps {
  platformOS?: string
  applicationId?: string | null
  sendIntent?: typeof Linking.sendIntent
  openSettings?: typeof Linking.openSettings
}

// Opens Android's per-app notification settings (where channels and system permission live)
// directly when possible, falling back to the generic app settings screen.
export async function openSystemNotificationSettings(
  deps: OpenNotificationSettingsDeps = {},
): Promise<void> {
  const os = deps.platformOS ?? Platform.OS
  const openSettings = deps.openSettings ?? (() => Linking.openSettings())
  if (os === 'android') {
    const sendIntent = deps.sendIntent ?? ((action, extras) => Linking.sendIntent(action, extras))
    const packageName = deps.applicationId ?? Application.applicationId ?? FALLBACK_ANDROID_PACKAGE
    try {
      await sendIntent('android.settings.APP_NOTIFICATION_SETTINGS', [
        { key: 'android.provider.extra.APP_PACKAGE', value: packageName },
      ])
      return
    } catch {
      // Fall back to generic app settings if the intent is unavailable on this device.
    }
  }
  await openSettings()
}
