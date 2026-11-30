import { Pressable, StyleSheet, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useI18n } from '../i18n'
import type { PushEventKind } from '../relay/types'
import type { ThemeColors } from '../theme/tokens'
import { useTheme } from '../theme/useTheme'
import type { HostEventNotification } from './routing'

export interface NotificationBannerProps {
  event: HostEventNotification
  onPress: (event: HostEventNotification) => void
  onDismiss: () => void
}

function accentColorForKind(kind: PushEventKind | null, colors: ThemeColors): string {
  switch (kind) {
    case 'task_blocked':
      return colors.red
    case 'task_finished':
      return colors.green
    case 'reply_finished':
      return colors.ink500
    default:
      return colors.blue
  }
}

export function NotificationBanner({ event, onPress, onDismiss }: NotificationBannerProps) {
  const { colors, radii } = useTheme()
  const { t } = useI18n()
  const accent = accentColorForKind(event.kind, colors)
  const title = event.title || t.app.name

  return (
    <SafeAreaView edges={['top']} pointerEvents="box-none" style={styles.overlay}>
      <View
        testID="foreground-notification-banner"
        style={[
          styles.card,
          {
            backgroundColor: colors.surfaceElevated,
            borderColor: colors.hairlineStrong,
            borderRadius: radii.card,
          },
        ]}
      >
        <View style={[styles.accentBar, { backgroundColor: accent }]} />
        <Pressable
          testID="foreground-notification-open"
          accessibilityRole="button"
          accessibilityLabel={title}
          onPress={() => onPress(event)}
          style={({ pressed }) => [
            styles.contentButton,
            { backgroundColor: pressed ? colors.surfaceHover : 'transparent' },
          ]}
        >
          <Text numberOfLines={1} style={[styles.title, { color: colors.ink }]}>
            {title}
          </Text>
          {event.body && (
            <Text numberOfLines={2} style={[styles.body, { color: colors.ink700 }]}>
              {event.body}
            </Text>
          )}
        </Pressable>
        <Pressable
          testID="foreground-notification-dismiss"
          accessibilityRole="button"
          accessibilityLabel={t.notifications.bannerDismiss}
          onPress={onDismiss}
          style={({ pressed }) => [
            styles.dismissButton,
            { backgroundColor: pressed ? colors.surfaceHover : 'transparent' },
          ]}
        >
          <Text style={[styles.dismissText, { color: colors.ink500 }]}>✕</Text>
        </Pressable>
      </View>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  overlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    paddingHorizontal: 12,
    paddingTop: 8,
    zIndex: 50,
  },
  card: {
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'stretch',
    overflow: 'hidden',
    elevation: 6,
    shadowColor: '#000',
    shadowOpacity: 0.16,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
  },
  accentBar: {
    width: 4,
  },
  contentButton: {
    flex: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 2,
    minWidth: 0,
  },
  title: {
    fontSize: 14.5,
    fontWeight: '700',
  },
  body: {
    fontSize: 13.5,
    lineHeight: 18,
  },
  dismissButton: {
    width: 38,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dismissText: {
    fontSize: 15,
    fontWeight: '600',
  },
})
