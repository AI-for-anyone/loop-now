import { useState } from 'react'
import {
  ActivityIndicator,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { BrandWordmark } from '../components/BrandWordmark'
import { formatLastSeen, useI18n } from '../i18n'
import type { RelayHost } from '../relay/types'
import { useTheme } from '../theme/useTheme'

export interface ComputersScreenProps {
  hosts: RelayHost[]
  loading: boolean
  refreshing: boolean
  errorMessage: string | null
  accountLabel: string
  signingOut: boolean
  showNotificationPrompt?: boolean
  requestingNotifications?: boolean
  notificationNotice?: string | null
  onRefresh: () => void
  onOpenHost: (host: RelayHost) => void
  onOpenSettings: () => void
  onSignOut: () => void
  onAllowNotifications?: () => void
  onDismissNotificationPrompt?: () => void
  onDismissNotificationNotice?: () => void
}

export function ComputersScreen({
  hosts,
  loading,
  refreshing,
  errorMessage,
  accountLabel,
  signingOut,
  showNotificationPrompt = false,
  requestingNotifications = false,
  notificationNotice = null,
  onRefresh,
  onOpenHost,
  onOpenSettings,
  onSignOut,
  onAllowNotifications,
  onDismissNotificationPrompt,
  onDismissNotificationNotice,
}: ComputersScreenProps) {
  const { colors, radii } = useTheme()
  const { t } = useI18n()
  const [offlineHostName, setOfflineHostName] = useState<string | null>(null)

  const displayNameOf = (host: RelayHost): string => host.name?.trim() || t.computers.unnamed

  const handlePressHost = (host: RelayHost) => {
    if (!host.online) {
      setOfflineHostName(displayNameOf(host))
      return
    }
    setOfflineHostName(null)
    onOpenHost(host)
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
        <BrandWordmark />
        <Pressable
          testID="open-settings-button"
          accessibilityRole="button"
          accessibilityLabel={t.computers.settingsButton}
          onPress={onOpenSettings}
          style={({ pressed }) => [
            styles.headerButton,
            {
              backgroundColor: pressed ? colors.surfaceHover : colors.surfaceControl,
              borderColor: colors.hairlineStrong,
              borderRadius: radii.ticket,
            },
          ]}
        >
          <Text style={[styles.headerButtonText, { color: colors.ink }]}>
            {t.computers.settingsButton}
          </Text>
        </Pressable>
      </View>

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={colors.blue}
            colors={[colors.blue]}
          />
        }
      >
        <View style={styles.titleRow}>
          <Text style={[styles.screenTitle, { color: colors.ink }]}>{t.computers.title}</Text>
          <Pressable
            testID="computers-refresh-button"
            accessibilityRole="button"
            onPress={onRefresh}
            disabled={loading || refreshing}
            style={({ pressed }) => [
              styles.smallButton,
              {
                backgroundColor: pressed ? colors.surfaceHover : colors.surfaceControl,
                borderColor: colors.hairline,
                borderRadius: radii.ticket,
                opacity: loading || refreshing ? 0.6 : 1,
              },
            ]}
          >
            <Text style={[styles.smallButtonText, { color: colors.ink700 }]}>
              {t.computers.refreshButton}
            </Text>
          </Pressable>
        </View>

        <View
          style={[
            styles.accountBar,
            {
              backgroundColor: colors.surfaceElevated,
              borderColor: colors.hairline,
              borderRadius: radii.card,
            },
          ]}
        >
          <Text numberOfLines={1} style={[styles.accountText, { color: colors.ink500 }]}>
            {t.computers.signedInAs(accountLabel)}
          </Text>
          <Pressable
            testID="computers-signout-button"
            accessibilityRole="button"
            disabled={signingOut}
            onPress={onSignOut}
          >
            <Text style={[styles.signOutLink, { color: colors.redText }]}>
              {t.computers.signOutButton}
            </Text>
          </Pressable>
        </View>

        {showNotificationPrompt && onAllowNotifications && (
          <View
            testID="notification-permission-prompt"
            style={[
              styles.noticeCard,
              {
                backgroundColor: colors.tintBlue,
                borderColor: colors.blue,
                borderRadius: radii.card,
              },
            ]}
          >
            <Text style={[styles.noticeTitle, { color: colors.ink }]}>
              {t.notifications.promptTitle}
            </Text>
            <Text style={[styles.noticeBody, { color: colors.ink700 }]}>
              {t.notifications.promptReason}
            </Text>
            <View style={styles.promptActions}>
              <Pressable
                testID="notification-prompt-allow"
                accessibilityRole="button"
                disabled={requestingNotifications}
                onPress={onAllowNotifications}
                style={({ pressed }) => [
                  styles.promptPrimaryButton,
                  {
                    backgroundColor: pressed ? colors.ctaPressed : colors.ctaBg,
                    borderRadius: radii.ticket,
                    opacity: requestingNotifications ? 0.65 : 1,
                  },
                ]}
              >
                <Text style={[styles.promptPrimaryText, { color: colors.ctaFg }]}>
                  {t.notifications.promptAllow}
                </Text>
              </Pressable>
              {onDismissNotificationPrompt && (
                <Pressable
                  testID="notification-prompt-dismiss"
                  accessibilityRole="button"
                  disabled={requestingNotifications}
                  onPress={onDismissNotificationPrompt}
                  style={styles.promptSecondaryButton}
                >
                  <Text style={[styles.promptSecondaryText, { color: colors.ink500 }]}>
                    {t.notifications.promptNotNow}
                  </Text>
                </Pressable>
              )}
            </View>
          </View>
        )}

        {notificationNotice && (
          <View
            testID="notification-route-notice"
            accessibilityRole="alert"
            style={[
              styles.noticeCard,
              {
                backgroundColor: colors.tintYellow,
                borderColor: colors.hairlineStrong,
                borderRadius: radii.card,
              },
            ]}
          >
            <Text style={[styles.noticeBody, { color: colors.ink700 }]}>{notificationNotice}</Text>
            {onDismissNotificationNotice && (
              <Pressable
                testID="notification-route-notice-dismiss"
                accessibilityRole="button"
                onPress={onDismissNotificationNotice}
                style={styles.noticeAction}
              >
                <Text style={[styles.noticeActionText, { color: colors.blue }]}>
                  {t.computers.dismiss}
                </Text>
              </Pressable>
            )}
          </View>
        )}

        {offlineHostName && (
          <View
            testID="offline-host-notice"
            accessibilityRole="alert"
            style={[
              styles.noticeCard,
              {
                backgroundColor: colors.tintYellow,
                borderColor: colors.hairlineStrong,
                borderRadius: radii.card,
              },
            ]}
          >
            <Text style={[styles.noticeTitle, { color: colors.ink }]}>
              {t.computers.offlineAlertTitle}
            </Text>
            <Text style={[styles.noticeBody, { color: colors.ink700 }]}>
              {t.computers.offlineAlertBody(offlineHostName)}
            </Text>
            <Pressable
              testID="offline-notice-dismiss"
              accessibilityRole="button"
              onPress={() => setOfflineHostName(null)}
              style={styles.noticeAction}
            >
              <Text style={[styles.noticeActionText, { color: colors.blue }]}>
                {t.computers.dismiss}
              </Text>
            </Pressable>
          </View>
        )}

        {errorMessage && (
          <View
            testID="computers-error-banner"
            accessibilityRole="alert"
            style={[
              styles.noticeCard,
              {
                backgroundColor: colors.tintRed,
                borderColor: colors.red,
                borderRadius: radii.card,
              },
            ]}
          >
            <Text style={[styles.noticeTitle, { color: colors.redText }]}>
              {t.computers.loadErrorTitle}
            </Text>
            <Text style={[styles.noticeBody, { color: colors.ink700 }]}>{errorMessage}</Text>
            <Pressable
              testID="computers-retry-button"
              accessibilityRole="button"
              onPress={onRefresh}
              style={styles.noticeAction}
            >
              <Text style={[styles.noticeActionText, { color: colors.redText }]}>
                {t.computers.retry}
              </Text>
            </Pressable>
          </View>
        )}

        {loading && hosts.length === 0 ? (
          <View style={styles.loadingState}>
            <ActivityIndicator size="small" color={colors.blue} />
            <Text style={[styles.loadingText, { color: colors.ink500 }]}>{t.computers.loading}</Text>
          </View>
        ) : hosts.length === 0 && !errorMessage ? (
          <View
            testID="computers-empty-state"
            style={[
              styles.emptyCard,
              {
                backgroundColor: colors.surfaceElevated,
                borderColor: colors.hairlineStrong,
                borderRadius: radii.panel,
              },
            ]}
          >
            <Text style={[styles.emptyTitle, { color: colors.ink }]}>{t.computers.emptyTitle}</Text>
            <Text style={[styles.emptyIntro, { color: colors.ink700 }]}>
              {t.computers.emptyIntro}
            </Text>
            <View style={styles.steps}>
              <Text style={[styles.stepText, { color: colors.ink700 }]}>
                {t.computers.emptyStep1}
              </Text>
              <Text style={[styles.stepText, { color: colors.ink700 }]}>
                {t.computers.emptyStep2}
              </Text>
              <Text style={[styles.stepText, { color: colors.ink700 }]}>
                {t.computers.emptyStep3}
              </Text>
            </View>
          </View>
        ) : (
          <View style={styles.list}>
            {hosts.map((host) => {
              const label = displayNameOf(host)
              return (
                <Pressable
                  key={host.id}
                  testID={`computer-row-${host.id}`}
                  accessibilityRole="button"
                  accessibilityLabel={`${label}, ${host.online ? t.computers.online : t.computers.offline}`}
                  onPress={() => handlePressHost(host)}
                  style={({ pressed }) => [
                    styles.hostCard,
                    {
                      backgroundColor: pressed ? colors.surfaceHover : colors.surfaceElevated,
                      borderColor: host.online ? colors.hairlineStrong : colors.hairline,
                      borderRadius: radii.card,
                      opacity: host.online ? 1 : 0.78,
                    },
                  ]}
                >
                  <View
                    style={[
                      styles.statusDot,
                      { backgroundColor: host.online ? colors.green : colors.inkFaint },
                    ]}
                  />
                  <View style={styles.hostMeta}>
                    <Text numberOfLines={1} style={[styles.hostName, { color: colors.ink }]}>
                      {label}
                    </Text>
                    <Text numberOfLines={1} style={[styles.hostAddress, { color: colors.ink500 }]}>
                      {host.hostname}
                    </Text>
                    <Text numberOfLines={1} style={[styles.hostLastSeen, { color: colors.ink500 }]}>
                      {formatLastSeen(host.lastSeenAt, t)}
                    </Text>
                  </View>
                  <View style={styles.hostRight}>
                    <View
                      style={[
                        styles.statusBadge,
                        {
                          backgroundColor: host.online ? colors.tintGreen : colors.surfaceSubtle,
                          borderRadius: radii.pill,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.statusBadgeText,
                          { color: host.online ? colors.greenText : colors.ink500 },
                        ]}
                      >
                        {host.online ? t.computers.online : t.computers.offline}
                      </Text>
                    </View>
                    {host.online && (
                      <Text style={[styles.chevron, { color: colors.ink500 }]}>›</Text>
                    )}
                  </View>
                </Pressable>
              )
            })}
          </View>
        )}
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
    paddingHorizontal: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headerButton: {
    height: 34,
    paddingHorizontal: 12,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  headerButtonText: {
    fontSize: 13.5,
    fontWeight: '600',
  },
  scrollContent: {
    paddingHorizontal: 16,
    paddingTop: 18,
    paddingBottom: 32,
    gap: 14,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  screenTitle: {
    fontSize: 22,
    fontWeight: '700',
    letterSpacing: -0.3,
  },
  smallButton: {
    height: 32,
    paddingHorizontal: 10,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  smallButtonText: {
    fontSize: 13,
    fontWeight: '500',
  },
  accountBar: {
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  accountText: {
    flex: 1,
    fontSize: 13,
  },
  signOutLink: {
    fontSize: 13,
    fontWeight: '600',
  },
  noticeCard: {
    borderWidth: 1,
    padding: 14,
    gap: 6,
  },
  noticeTitle: {
    fontSize: 15,
    fontWeight: '700',
  },
  noticeBody: {
    fontSize: 14,
    lineHeight: 20,
  },
  noticeAction: {
    alignSelf: 'flex-start',
    marginTop: 4,
    paddingVertical: 2,
  },
  noticeActionText: {
    fontSize: 14,
    fontWeight: '600',
  },
  promptActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginTop: 4,
  },
  promptPrimaryButton: {
    height: 36,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  promptPrimaryText: {
    fontSize: 13.5,
    fontWeight: '600',
  },
  promptSecondaryButton: {
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  promptSecondaryText: {
    fontSize: 13.5,
    fontWeight: '500',
  },
  loadingState: {
    paddingVertical: 48,
    alignItems: 'center',
    gap: 12,
  },
  loadingText: {
    fontSize: 14.5,
  },
  emptyCard: {
    borderWidth: 1,
    padding: 18,
    gap: 10,
  },
  emptyTitle: {
    fontSize: 17,
    fontWeight: '700',
  },
  emptyIntro: {
    fontSize: 14.5,
    lineHeight: 21,
  },
  steps: {
    gap: 8,
    marginTop: 4,
  },
  stepText: {
    fontSize: 14,
    lineHeight: 20,
  },
  list: {
    gap: 10,
  },
  hostCard: {
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  statusDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  hostMeta: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  hostName: {
    fontSize: 16,
    fontWeight: '600',
  },
  hostAddress: {
    fontSize: 12.5,
    fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' }),
  },
  hostLastSeen: {
    fontSize: 12.5,
    marginTop: 2,
  },
  hostRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  statusBadge: {
    paddingHorizontal: 9,
    paddingVertical: 4,
  },
  statusBadgeText: {
    fontSize: 12,
    fontWeight: '600',
  },
  chevron: {
    fontSize: 22,
    lineHeight: 24,
    fontWeight: '400',
  },
})
