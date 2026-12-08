import {
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { getAppVersion } from '../config/env'
import { useI18n } from '../i18n'
import {
  defaultNotificationPreferences,
  type NotificationPreferences,
} from '../notifications/preferencesStore'
import type { NotificationPermissionState } from '../notifications/pushManager'
import { ALL_PUSH_EVENT_KINDS, type PushEventKind } from '../relay/types'
import { useTheme } from '../theme/useTheme'

export interface SettingsScreenProps {
  accountLabel: string
  signingOut: boolean
  notificationsSupported?: boolean
  notificationPermission?: NotificationPermissionState
  notificationPrefs?: NotificationPreferences
  notificationSyncing?: boolean
  notificationError?: string | null
  // Deleting the account (Settings › Account › Delete account); the row shows only with onDeleteAccount.
  deletingAccount?: boolean
  deleteAccountError?: string | null
  onBack: () => void
  onOpenComputers: () => void
  onSignOut: () => void
  onToggleNotifications?: (enabled: boolean) => void
  onToggleNotificationKind?: (kind: PushEventKind, enabled: boolean) => void
  onOpenSystemNotificationSettings?: () => void
  // Called after the person confirmed twice.
  onDeleteAccount?: () => void
}

export function SettingsScreen({
  accountLabel,
  signingOut,
  notificationsSupported = Platform.OS === 'android' || Platform.OS === 'ios',
  notificationPermission = 'granted',
  notificationPrefs = defaultNotificationPreferences(),
  notificationSyncing = false,
  notificationError = null,
  deletingAccount = false,
  deleteAccountError = null,
  onBack,
  onOpenComputers,
  onSignOut,
  onToggleNotifications,
  onToggleNotificationKind,
  onOpenSystemNotificationSettings,
  onDeleteAccount,
}: SettingsScreenProps) {
  const { colors, mode, radii } = useTheme()
  const { t } = useI18n()
  const appVersion = getAppVersion()
  const masterOn = notificationsSupported && notificationPrefs.enabled
  const permissionDenied = notificationsSupported && notificationPermission === 'denied'
  const accountBusy = signingOut || deletingAccount

  // Two confirmations: the first asks, the second names what goes and that it cannot be undone.
  const confirmDeleteAccount = () => {
    if (!onDeleteAccount || accountBusy) return
    Alert.alert(t.settings.deleteAccountConfirmTitle, t.settings.deleteAccountConfirmBody, [
      { text: t.settings.deleteAccountCancel, style: 'cancel' },
      {
        text: t.settings.deleteAccountConfirmContinue,
        style: 'destructive',
        onPress: () => {
          Alert.alert(t.settings.deleteAccountFinalTitle, t.settings.deleteAccountFinalBody(accountLabel), [
            { text: t.settings.deleteAccountCancel, style: 'cancel' },
            {
              text: t.settings.deleteAccountFinalAction,
              style: 'destructive',
              onPress: () => onDeleteAccount(),
            },
          ])
        },
      },
    ])
  }

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.surfaceCanvas }]}>
      <View
        style={[
          styles.header,
          {
            backgroundColor: colors.headerBg,
            borderBottomColor: colors.headerBorder,
          },
        ]}
      >
        <Pressable
          testID="settings-back-button"
          accessibilityRole="button"
          accessibilityLabel={t.settings.back}
          onPress={onBack}
          style={({ pressed }) => [
            styles.backButton,
            {
              backgroundColor: pressed ? colors.surfaceHover : 'transparent',
              borderRadius: radii.ticket,
            },
          ]}
        >
          <Text style={[styles.backText, { color: colors.ink }]}>← {t.settings.back}</Text>
        </Pressable>
        <Text style={[styles.headerTitle, { color: colors.ink }]}>{t.settings.title}</Text>
        <View style={styles.headerSpacer} />
      </View>

      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.section}>
          <Text style={[styles.sectionLabel, { color: colors.ink500 }]}>
            {t.settings.accountSection}
          </Text>
          <View
            style={[
              styles.card,
              {
                backgroundColor: colors.surfaceElevated,
                borderColor: colors.hairlineStrong,
                borderRadius: radii.card,
              },
            ]}
          >
            <View style={styles.row}>
              <Text style={[styles.rowLabel, { color: colors.ink500 }]}>
                {t.settings.signedInLabel}
              </Text>
              <Text numberOfLines={1} style={[styles.rowValue, { color: colors.ink }]}>
                {accountLabel}
              </Text>
            </View>
            <View style={[styles.divider, { backgroundColor: colors.hairline }]} />
            <Pressable
              testID="settings-signout-button"
              accessibilityRole="button"
              disabled={accountBusy}
              onPress={onSignOut}
              style={({ pressed }) => [
                styles.signOutButton,
                {
                  backgroundColor: pressed ? colors.tintRed : 'transparent',
                  borderColor: colors.red,
                  borderRadius: radii.ticket,
                  opacity: accountBusy ? 0.6 : 1,
                },
              ]}
            >
              {signingOut ? (
                <View style={styles.buttonRow}>
                  <ActivityIndicator size="small" color={colors.redText} />
                  <Text style={[styles.signOutText, { color: colors.redText }]}>
                    {t.settings.signingOut}
                  </Text>
                </View>
              ) : (
                <Text style={[styles.signOutText, { color: colors.redText }]}>
                  {t.settings.signOut}
                </Text>
              )}
            </Pressable>

            {onDeleteAccount && (
              <>
                <View style={[styles.divider, { backgroundColor: colors.hairline }]} />
                <Pressable
                  testID="settings-delete-account-button"
                  accessibilityRole="button"
                  accessibilityLabel={t.settings.deleteAccount}
                  accessibilityState={{ disabled: accountBusy, busy: deletingAccount }}
                  disabled={accountBusy}
                  onPress={confirmDeleteAccount}
                  style={({ pressed }) => [
                    styles.systemSettingsRow,
                    {
                      backgroundColor: pressed ? colors.tintRed : 'transparent',
                      borderRadius: radii.ticket,
                      opacity: signingOut ? 0.6 : 1,
                    },
                  ]}
                >
                  <View style={styles.linkTextBlock}>
                    {deletingAccount ? (
                      <View style={styles.buttonRow}>
                        <ActivityIndicator size="small" color={colors.redText} />
                        <Text style={[styles.systemSettingsTitle, { color: colors.redText }]}>
                          {t.settings.deletingAccount}
                        </Text>
                      </View>
                    ) : (
                      <Text style={[styles.systemSettingsTitle, { color: colors.redText }]}>
                        {t.settings.deleteAccount}
                      </Text>
                    )}
                    <Text style={[styles.switchHint, { color: colors.ink500 }]}>
                      {t.settings.deleteAccountHint}
                    </Text>
                  </View>
                </Pressable>
                {deleteAccountError && (
                  <View
                    testID="settings-delete-account-error"
                    accessibilityRole="alert"
                    style={[
                      styles.inlineNotice,
                      {
                        backgroundColor: colors.tintRed,
                        borderColor: colors.red,
                        borderRadius: radii.ticket,
                      },
                    ]}
                  >
                    <Text style={[styles.inlineNoticeText, { color: colors.redText }]}>
                      {deleteAccountError}
                    </Text>
                  </View>
                )}
              </>
            )}
          </View>
        </View>

        <View style={styles.section}>
          <Text style={[styles.sectionLabel, { color: colors.ink500 }]}>
            {t.settings.notificationsSection}
          </Text>
          <View
            style={[
              styles.card,
              {
                backgroundColor: colors.surfaceElevated,
                borderColor: colors.hairlineStrong,
                borderRadius: radii.card,
              },
            ]}
          >
            <View style={styles.switchRow}>
              <View style={styles.switchTextBlock}>
                <Text style={[styles.switchTitle, { color: colors.ink }]}>
                  {t.settings.notificationsToggleLabel}
                </Text>
                <Text style={[styles.switchHint, { color: colors.ink500 }]}>
                  {!notificationsSupported
                    ? t.settings.notificationsUnsupported
                    : Platform.OS === 'ios'
                      ? t.settings.notificationsPrivacyNoteIos
                      : t.settings.notificationsPrivacyNote}
                </Text>
              </View>
              <Switch
                testID="settings-notifications-toggle"
                accessibilityLabel={t.settings.notificationsToggleLabel}
                value={masterOn}
                disabled={!notificationsSupported || notificationSyncing || !onToggleNotifications}
                onValueChange={(value) => onToggleNotifications?.(value)}
                trackColor={{ false: colors.hairlineStrong, true: colors.blue }}
                thumbColor={colors.surfaceElevated}
              />
            </View>

            {permissionDenied && notificationPrefs.enabled && (
              <View
                testID="settings-notifications-denied-notice"
                style={[
                  styles.inlineNotice,
                  {
                    backgroundColor: colors.tintYellow,
                    borderColor: colors.hairlineStrong,
                    borderRadius: radii.ticket,
                  },
                ]}
              >
                <Text style={[styles.inlineNoticeText, { color: colors.ink700 }]}>
                  {t.settings.notificationsPermissionDenied}
                </Text>
              </View>
            )}

            {notificationError && (
              <View
                testID="settings-notifications-error"
                accessibilityRole="alert"
                style={[
                  styles.inlineNotice,
                  {
                    backgroundColor: colors.tintRed,
                    borderColor: colors.red,
                    borderRadius: radii.ticket,
                  },
                ]}
              >
                <Text style={[styles.inlineNoticeText, { color: colors.redText }]}>
                  {notificationError}
                </Text>
              </View>
            )}

            {notificationsSupported && (
              <>
                <View style={[styles.divider, { backgroundColor: colors.hairline }]} />
                <Text style={[styles.subGroupLabel, { color: colors.ink500 }]}>
                  {t.settings.notificationsKindsLabel}
                </Text>
                <View style={styles.kindsList}>
                  {ALL_PUSH_EVENT_KINDS.map((kind) => {
                    const copy = t.settings.kinds[kind]
                    const checked = notificationPrefs.kinds[kind] === true
                    const kindDisabled =
                      !masterOn || notificationSyncing || !onToggleNotificationKind
                    return (
                      <View
                        key={kind}
                        style={[styles.kindRow, !masterOn && styles.kindRowDisabled]}
                      >
                        <View style={styles.switchTextBlock}>
                          <Text style={[styles.kindLabel, { color: colors.ink }]}>
                            {copy.label}
                          </Text>
                          <Text style={[styles.switchHint, { color: colors.ink500 }]}>
                            {copy.hint}
                          </Text>
                        </View>
                        <Switch
                          testID={`settings-kind-${kind}`}
                          accessibilityLabel={copy.label}
                          value={checked}
                          disabled={kindDisabled}
                          onValueChange={(value) => onToggleNotificationKind?.(kind, value)}
                          trackColor={{ false: colors.hairlineStrong, true: colors.blue }}
                          thumbColor={colors.surfaceElevated}
                        />
                      </View>
                    )
                  })}
                </View>
              </>
            )}

            <View style={[styles.divider, { backgroundColor: colors.hairline }]} />
            <Pressable
              testID="settings-android-notifications-link"
              accessibilityRole="button"
              onPress={() => onOpenSystemNotificationSettings?.()}
              style={({ pressed }) => [
                styles.systemSettingsRow,
                {
                  backgroundColor: pressed ? colors.surfaceHover : 'transparent',
                  borderRadius: radii.ticket,
                },
              ]}
            >
              <View style={styles.linkTextBlock}>
                <Text style={[styles.systemSettingsTitle, { color: colors.ink }]}>
                  {Platform.OS === 'android'
                    ? t.settings.androidSettingsLink
                    : t.settings.systemSettingsLink}
                </Text>
                <Text style={[styles.switchHint, { color: colors.ink500 }]}>
                  {Platform.OS === 'android'
                    ? t.settings.androidSettingsHint
                    : t.settings.iosSettingsHint}
                </Text>
              </View>
              <Text style={[styles.chevron, { color: colors.ink500 }]}>›</Text>
            </Pressable>
          </View>
        </View>

        <View style={styles.section}>
          <Text style={[styles.sectionLabel, { color: colors.ink500 }]}>
            {t.settings.computersSection}
          </Text>
          <Pressable
            testID="settings-computers-link"
            accessibilityRole="button"
            onPress={onOpenComputers}
            style={({ pressed }) => [
              styles.card,
              styles.linkCard,
              {
                backgroundColor: pressed ? colors.surfaceHover : colors.surfaceElevated,
                borderColor: colors.hairlineStrong,
                borderRadius: radii.card,
              },
            ]}
          >
            <View style={styles.linkTextBlock}>
              <Text style={[styles.linkTitle, { color: colors.ink }]}>
                {t.settings.computersLink}
              </Text>
              <Text style={[styles.linkHint, { color: colors.ink500 }]}>
                {t.settings.computersHint}
              </Text>
            </View>
            <Text style={[styles.chevron, { color: colors.ink500 }]}>›</Text>
          </Pressable>
        </View>

        <View style={styles.section}>
          <Text style={[styles.sectionLabel, { color: colors.ink500 }]}>
            {t.settings.aboutSection}
          </Text>
          <View
            style={[
              styles.card,
              {
                backgroundColor: colors.surfaceElevated,
                borderColor: colors.hairlineStrong,
                borderRadius: radii.card,
              },
            ]}
          >
            <View style={styles.row}>
              <Text style={[styles.rowLabel, { color: colors.ink500 }]}>
                {t.settings.versionLabel}
              </Text>
              <Text testID="settings-version-value" style={[styles.rowValue, { color: colors.ink }]}>
                {appVersion}
              </Text>
            </View>
            <View style={[styles.divider, { backgroundColor: colors.hairline }]} />
            <View style={styles.row}>
              <Text style={[styles.rowLabel, { color: colors.ink500 }]}>
                {t.settings.appearanceLabel}
              </Text>
              <Text style={[styles.rowValue, { color: colors.ink }]}>
                {mode === 'dark' ? t.settings.appearanceSystemDark : t.settings.appearanceSystemLight}
              </Text>
            </View>
            <View style={[styles.divider, { backgroundColor: colors.hairline }]} />
            <View style={styles.row}>
              <Text style={[styles.rowLabel, { color: colors.ink500 }]}>
                {t.settings.languageLabel}
              </Text>
              <Text style={[styles.rowValue, { color: colors.ink }]}>
                {t.settings.languageSystem}
              </Text>
            </View>
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
  },
  header: {
    height: 52,
    paddingHorizontal: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  backButton: {
    paddingHorizontal: 8,
    paddingVertical: 6,
    minWidth: 72,
  },
  backText: {
    fontSize: 15,
    fontWeight: '600',
  },
  headerTitle: {
    fontSize: 16.5,
    fontWeight: '700',
  },
  headerSpacer: {
    minWidth: 72,
  },
  content: {
    paddingHorizontal: 16,
    paddingTop: 20,
    paddingBottom: 32,
    gap: 20,
  },
  section: {
    gap: 8,
  },
  sectionLabel: {
    fontSize: 12.5,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    paddingHorizontal: 4,
  },
  card: {
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 12,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    minHeight: 28,
  },
  rowLabel: {
    fontSize: 14.5,
  },
  rowValue: {
    fontSize: 14.5,
    fontWeight: '600',
    flexShrink: 1,
    textAlign: 'right',
  },
  divider: {
    height: StyleSheet.hairlineWidth,
  },
  signOutButton: {
    height: 42,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  signOutText: {
    fontSize: 15,
    fontWeight: '600',
  },
  linkCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  linkTextBlock: {
    flex: 1,
    gap: 3,
  },
  linkTitle: {
    fontSize: 15.5,
    fontWeight: '600',
  },
  linkHint: {
    fontSize: 13.5,
  },
  chevron: {
    fontSize: 22,
    lineHeight: 24,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  switchTextBlock: {
    flex: 1,
    gap: 2,
    minWidth: 0,
  },
  switchTitle: {
    fontSize: 15,
    fontWeight: '600',
  },
  switchHint: {
    fontSize: 13,
    lineHeight: 18,
  },
  subGroupLabel: {
    fontSize: 12,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  kindsList: {
    gap: 12,
  },
  kindRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  kindRowDisabled: {
    opacity: 0.48,
  },
  kindLabel: {
    fontSize: 14.5,
    fontWeight: '500',
  },
  inlineNotice: {
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  inlineNoticeText: {
    fontSize: 13,
    lineHeight: 18,
  },
  systemSettingsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 4,
    gap: 8,
  },
  systemSettingsTitle: {
    fontSize: 14.5,
    fontWeight: '600',
  },
})
