import { Platform } from 'react-native'
import * as Notifications from 'expo-notifications'

export type NotificationChannelId = 'approvals' | 'questions' | 'tasks' | 'replies'

export interface NotificationChannelCopy {
  approvals: { name: string; description: string }
  questions: { name: string; description: string }
  tasks: { name: string; description: string }
  replies: { name: string; description: string }
}

export interface NotificationChannelSpec {
  id: NotificationChannelId
  importance: Notifications.AndroidImportance
  vibrationPattern: number[]
  lightColor: string
}

export const ANDROID_NOTIFICATION_CHANNELS: readonly NotificationChannelSpec[] = [
  {
    id: 'approvals',
    importance: Notifications.AndroidImportance.HIGH,
    vibrationPattern: [0, 250, 150, 250],
    lightColor: '#0066DB',
  },
  {
    id: 'questions',
    importance: Notifications.AndroidImportance.HIGH,
    vibrationPattern: [0, 250, 150, 250],
    lightColor: '#0066DB',
  },
  {
    id: 'tasks',
    importance: Notifications.AndroidImportance.HIGH,
    vibrationPattern: [0, 200],
    lightColor: '#0D9488',
  },
  {
    id: 'replies',
    importance: Notifications.AndroidImportance.DEFAULT,
    vibrationPattern: [0, 150],
    lightColor: '#0066DB',
  },
]

export interface ChannelSetupDeps {
  platformOS?: string
  setNotificationChannelAsync?: typeof Notifications.setNotificationChannelAsync
}

// Registers or updates the four Android notification channels matching the relay's channel_id values
// (approvals, questions, tasks, replies) with localized names and descriptions.
export async function ensureAndroidNotificationChannels(
  copy: NotificationChannelCopy,
  deps: ChannelSetupDeps = {},
): Promise<void> {
  const os = deps.platformOS ?? Platform.OS
  if (os !== 'android') return
  const setChannel = deps.setNotificationChannelAsync ?? Notifications.setNotificationChannelAsync
  for (const spec of ANDROID_NOTIFICATION_CHANNELS) {
    const labels = copy[spec.id]
    await setChannel(spec.id, {
      name: labels.name,
      description: labels.description,
      importance: spec.importance,
      vibrationPattern: spec.vibrationPattern,
      lightColor: spec.lightColor,
      enableVibrate: true,
      showBadge: true,
    })
  }
}
