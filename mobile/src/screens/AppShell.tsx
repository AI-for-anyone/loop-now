import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  AppState,
  BackHandler,
  Platform,
  StyleSheet,
  View,
} from 'react-native'
import * as Device from 'expo-device'
import * as Notifications from 'expo-notifications'
import { useAuth, useUser } from '@clerk/expo'
import { SignInScreen } from '../auth/SignInScreen'
import { getAppVersion, getRelayAllowedOrigins, getRelayBaseUrl } from '../config/env'
import { useI18n } from '../i18n'
import {
  ensureAndroidNotificationChannels,
  ensureIosNotificationCategories,
} from '../notifications/channels'
import { NotificationBanner } from '../notifications/NotificationBanner'
import { openSystemNotificationSettings } from '../notifications/openSystemSettings'
import {
  createNotificationPreferencesStore,
  defaultNotificationPreferences,
  enabledKindsFromPreferences,
  type NotificationPreferences,
  type NotificationPreferencesStore,
} from '../notifications/preferencesStore'
import {
  extractValidPushToken,
  getSupportedPushPlatform,
  normalizePermissionState,
  PushRegistrationError,
  syncPushRegistration,
  unregisterCurrentPushToken,
  type NotificationPermissionState,
} from '../notifications/pushManager'
import {
  matchNotificationHost,
  parseHostEventNotification,
  parseHostEventNotificationResponse,
  type HostEventNotification,
} from '../notifications/routing'
import { createRelayClient } from '../relay/client'
import { formatDeviceName } from '../relay/deviceName'
import { RelayApiError, type PushEventKind, type RelayHost } from '../relay/types'
import {
  DeleteAccountError,
  describeDeleteAccountError,
  performDeleteAccount,
} from '../session/deleteAccount'
import { createPairedStore, type PairedStore } from '../session/pairedStore'
import { performSignOut } from '../session/signOut'
import { useTheme } from '../theme/useTheme'
import type { HostTargetNavigation } from '../webview/HostWebView'
import { HostWorkspace, type HostWorkspaceHandle } from '../webview/HostWorkspace'
import { clearWebViewSessionData } from '../webview/webViewSession'
import { ComputersScreen } from './ComputersScreen'
import { SettingsScreen } from './SettingsScreen'

type RouteName = 'computers' | 'workspace' | 'settings'

const REFRESH_INTERVAL_MS = 30_000
const FOREGROUND_BANNER_TIMEOUT_MS = 6_000
const MAX_HANDLED_RESPONSES = 50

// Suppress duplicate OS notification popups while the app is in the foreground;
// SignedInShell displays an in-app NotificationBanner instead.
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: false,
    shouldShowList: false,
    shouldPlaySound: false,
    shouldSetBadge: false,
  }),
})

function registrationSignature(token: string, locale: string, prefs: NotificationPreferences): string {
  return `${token}|${locale}|${enabledKindsFromPreferences(prefs).join(',')}`
}

interface SignedInShellProps {
  userId: string
  accountLabel: string
  pairedStore: PairedStore
  notificationStore: NotificationPreferencesStore
  getToken: (options?: { skipCache?: boolean }) => Promise<string | null>
  signingOut: boolean
  onRegisterReset: (reset: (() => void) | null) => void
  onRegisterUnregisterPush: (unregister: (() => Promise<void>) | null) => void
  onRequestSignOut: (expired: boolean) => Promise<void>
  // Clerk's own client call that deletes the signed-in user (after the relay deleted the account).
  onDeleteClerkUser: () => Promise<void>
  // Local cleanup and sign-out once the account is gone; no relay call.
  onAccountDeleted: () => Promise<void>
}

function SignedInShell({
  userId,
  accountLabel,
  pairedStore,
  notificationStore,
  getToken,
  signingOut,
  onRegisterReset,
  onRegisterUnregisterPush,
  onRequestSignOut,
  onDeleteClerkUser,
  onAccountDeleted,
}: SignedInShellProps) {
  const { colors } = useTheme()
  const { locale, t } = useI18n()

  const relayBaseUrl = useMemo(() => getRelayBaseUrl(), [])
  const relayOrigins = useMemo(() => getRelayAllowedOrigins(relayBaseUrl), [relayBaseUrl])
  const deviceName = useMemo(() => formatDeviceName(Device.modelName), [])
  const appVersion = useMemo(() => getAppVersion(), [])
  const notificationsSupported = getSupportedPushPlatform(Platform.OS) !== null

  const [route, setRoute] = useState<RouteName>('computers')
  const [returnRoute, setReturnRoute] = useState<'computers' | 'workspace'>('computers')
  const [hosts, setHosts] = useState<RelayHost[]>([])
  const [openedHosts, setOpenedHosts] = useState<RelayHost[]>([])
  const [activeHostId, setActiveHostId] = useState<string | null>(null)
  const [hostNavigations, setHostNavigations] = useState<Record<string, HostTargetNavigation>>({})
  const [loadingHosts, setLoadingHosts] = useState(true)
  const [refreshingHosts, setRefreshingHosts] = useState(false)
  const [hostsError, setHostsError] = useState<string | null>(null)

  const [prefsLoaded, setPrefsLoaded] = useState(false)
  const [notificationPrefs, setNotificationPrefs] = useState<NotificationPreferences>(
    defaultNotificationPreferences,
  )
  const [notificationPermission, setNotificationPermission] = useState<NotificationPermissionState>(
    notificationsSupported ? 'undetermined' : 'unsupported',
  )
  const [notificationSyncing, setNotificationSyncing] = useState(false)
  const [notificationError, setNotificationError] = useState<string | null>(null)
  const [foregroundBanner, setForegroundBanner] = useState<HostEventNotification | null>(null)
  const [notificationNotice, setNotificationNotice] = useState<string | null>(null)
  const [deletingAccount, setDeletingAccount] = useState(false)
  const [deleteAccountError, setDeleteAccountError] = useState<string | null>(null)

  const workspaceRef = useRef<HostWorkspaceHandle | null>(null)
  const initialState = AppState.currentState
  const appStateRef = useRef<string>(
    initialState === 'background' || initialState === 'inactive' ? initialState : 'active',
  )
  const mountedRef = useRef(true)
  const signingOutRef = useRef(signingOut)
  const hostsRef = useRef<RelayHost[]>([])
  const loadingHostsRef = useRef(true)
  const navSeqRef = useRef(0)
  const prefsRef = useRef<NotificationPreferences>(notificationPrefs)
  const permissionRef = useRef<NotificationPermissionState>(notificationPermission)
  const localeRef = useRef(locale)
  const messagesRef = useRef(t)
  const activePushTokenRef = useRef<string | null>(null)
  const lastSyncedSignatureRef = useRef<string | null>(null)
  const pushSyncSeqRef = useRef(0)
  // The latest sync that showed the busy state; it clears that state even if a quiet sync starts after it.
  const surfacedSyncSeqRef = useRef(0)
  // Syncs that may show the system permission dialog and have not finished yet.
  const permissionAsksRef = useRef(0)
  const handledResponseKeysRef = useRef<Set<string>>(new Set())
  const pendingRouteEventRef = useRef<HostEventNotification | null>(null)
  const bannerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const deletingAccountRef = useRef(false)
  // The relay deleted the account but Clerk did not delete the user: a retry may start while this
  // session's own relay calls stay stopped.
  const relayAccountGoneRef = useRef(false)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (bannerTimerRef.current) {
        clearTimeout(bannerTimerRef.current)
        bannerTimerRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    signingOutRef.current = signingOut
  }, [signingOut])

  useEffect(() => {
    hostsRef.current = hosts
  }, [hosts])

  useEffect(() => {
    loadingHostsRef.current = loadingHosts
  }, [loadingHosts])

  useEffect(() => {
    prefsRef.current = notificationPrefs
  }, [notificationPrefs])

  useEffect(() => {
    permissionRef.current = notificationPermission
  }, [notificationPermission])

  useEffect(() => {
    localeRef.current = locale
    messagesRef.current = t
  }, [locale, t])

  const relay = useMemo(
    () =>
      createRelayClient({
        baseUrl: relayBaseUrl,
        getToken: async (options) => getToken({ skipCache: options?.skipCache }),
        onUnauthorized: () => {
          void onRequestSignOut(true)
        },
      }),
    [getToken, onRequestSignOut, relayBaseUrl],
  )

  const openHost = useCallback((host: RelayHost) => {
    if (!host.online) return
    setOpenedHosts((prev) => {
      if (prev.some((item) => item.id === host.id)) {
        return prev.map((item) => (item.id === host.id ? host : item))
      }
      return [...prev, host]
    })
    setActiveHostId(host.id)
    setRoute('workspace')
  }, [])

  const openHostAtPath = useCallback((host: RelayHost, path: string) => {
    setOpenedHosts((prev) => {
      if (prev.some((item) => item.id === host.id)) {
        return prev.map((item) => (item.id === host.id ? host : item))
      }
      return [...prev, host]
    })
    navSeqRef.current += 1
    const seq = navSeqRef.current
    setHostNavigations((prev) => ({
      ...prev,
      [host.id]: { path, seq },
    }))
    setActiveHostId(host.id)
    setRoute('workspace')
  }, [])

  const routeNotificationEvent = useCallback(
    async (event: HostEventNotification) => {
      if (signingOutRef.current) return
      setForegroundBanner(null)
      if (bannerTimerRef.current) {
        clearTimeout(bannerTimerRef.current)
        bannerTimerRef.current = null
      }
      setNotificationNotice(null)

      if (loadingHostsRef.current) {
        pendingRouteEventRef.current = event
        return
      }

      let currentHosts = hostsRef.current
      let match = matchNotificationHost(event, currentHosts)
      if (match.status !== 'matched') {
        try {
          const freshHosts = await relay.listHosts()
          if (!mountedRef.current || signingOutRef.current) return
          hostsRef.current = freshHosts
          setHosts(freshHosts)
          setHostsError(null)
          setOpenedHosts((prev) =>
            prev.map((existing) => freshHosts.find((item) => item.id === existing.id) ?? existing),
          )
          currentHosts = freshHosts
          match = matchNotificationHost(event, currentHosts)
        } catch {
          // Keep the last known match state when refresh fails.
        }
      }

      if (!mountedRef.current || signingOutRef.current) return
      if (match.status === 'matched') {
        openHostAtPath(match.host, match.path)
        return
      }
      setRoute('computers')
      if (match.status === 'offline') {
        const label = match.host.name?.trim() || messagesRef.current.computers.unnamed
        setNotificationNotice(messagesRef.current.notifications.routeOffline(label))
        return
      }
      setNotificationNotice(messagesRef.current.notifications.routeNotFound)
    },
    [openHostAtPath, relay],
  )

  const handleNotificationResponseEvent = useCallback(
    (event: HostEventNotification | null) => {
      if (!event || signingOutRef.current) return
      const seen = handledResponseKeysRef.current
      if (seen.has(event.responseKey)) return
      if (seen.size >= MAX_HANDLED_RESPONSES) {
        seen.clear()
      }
      seen.add(event.responseKey)
      void routeNotificationEvent(event)
    },
    [routeNotificationEvent],
  )

  const showForegroundNotification = useCallback((event: HostEventNotification) => {
    if (signingOutRef.current) return
    setForegroundBanner(event)
    if (bannerTimerRef.current) {
      clearTimeout(bannerTimerRef.current)
    }
    bannerTimerRef.current = setTimeout(() => {
      bannerTimerRef.current = null
      if (mountedRef.current) {
        setForegroundBanner(null)
      }
    }, FOREGROUND_BANNER_TIMEOUT_MS)
  }, [])

  const runPushSync = useCallback(
    async (
      prefs: NotificationPreferences,
      opts: { requestPermission?: boolean; overrideToken?: string | null; surfaceError?: boolean } = {},
    ) => {
      if (signingOutRef.current) return
      const seq = (pushSyncSeqRef.current += 1)
      if (opts.surfaceError) {
        surfacedSyncSeqRef.current = seq
        setNotificationSyncing(true)
        setNotificationError(null)
      }
      if (opts.requestPermission) permissionAsksRef.current += 1
      try {
        const result = await syncPushRegistration({
          userId,
          prefs,
          locale: localeRef.current,
          deviceName,
          appVersion,
          relay,
          store: notificationStore,
          overrideToken: opts.overrideToken,
          requestPermission: opts.requestPermission,
        })
        if (!mountedRef.current || seq !== pushSyncSeqRef.current || signingOutRef.current) return
        setNotificationPermission(result.permission)
        permissionRef.current = result.permission
        if (result.registered && result.token) {
          activePushTokenRef.current = result.token
          lastSyncedSignatureRef.current = registrationSignature(result.token, localeRef.current, prefs)
        } else if (!prefs.enabled) {
          activePushTokenRef.current = null
          lastSyncedSignatureRef.current = null
        }
        setNotificationError(null)
        return result
      } catch (cause) {
        if (!mountedRef.current || seq !== pushSyncSeqRef.current || signingOutRef.current) return
        let relayError = cause
        if (cause instanceof PushRegistrationError) {
          // The system answer stands even though the relay call failed.
          setNotificationPermission(cause.permission)
          permissionRef.current = cause.permission
          relayError = cause.relayError
        }
        if (relayError instanceof RelayApiError && relayError.code === 'unauthorized') return
        if (Platform.OS === 'ios' && relayError instanceof RelayApiError && relayError.status === 400) {
          // A relay without iOS support refuses APNs tokens. Say so even after a background sync: it
          // lasts until the relay is updated, and the next sync then registers on its own.
          setNotificationError(messagesRef.current.settings.notificationsIosNotReady)
        } else if (opts.surfaceError) {
          setNotificationError(messagesRef.current.settings.notificationsSyncError)
        }
        return undefined
      } finally {
        if (opts.requestPermission) permissionAsksRef.current -= 1
        if (mountedRef.current && opts.surfaceError && seq === surfacedSyncSeqRef.current) {
          setNotificationSyncing(false)
        }
      }
    },
    [appVersion, deviceName, notificationStore, relay, userId],
  )

  const loadHosts = useCallback(
    async (mode: 'initial' | 'refresh' | 'background') => {
      // No relay calls while signing out or deleting the account.
      if (signingOutRef.current) return
      if (mode === 'refresh') setRefreshingHosts(true)
      try {
        const nextHosts = await relay.listHosts()
        hostsRef.current = nextHosts
        setHosts(nextHosts)
        setHostsError(null)
        // Keep metadata (online/name/hostname) synced for already-opened WebViews.
        setOpenedHosts((prev) =>
          prev.map((existing) => nextHosts.find((item) => item.id === existing.id) ?? existing),
        )
      } catch (cause) {
        if (cause instanceof RelayApiError && cause.code === 'unauthorized') {
          return
        }
        const detail =
          cause instanceof RelayApiError && cause.code === 'unreachable'
            ? t.workspace.openErrors.unreachable
            : cause instanceof RelayApiError && cause.serverMessage
              ? cause.serverMessage
              : t.workspace.openErrors.generic
        setHostsError(detail)
      } finally {
        if (mode === 'initial') {
          loadingHostsRef.current = false
          setLoadingHosts(false)
        }
        if (mode === 'refresh') setRefreshingHosts(false)
      }
    },
    [relay, t.workspace.openErrors.generic, t.workspace.openErrors.unreachable],
  )

  // Clear hosts and unmount mounted WebViews as soon as sign-out begins.
  useEffect(() => {
    onRegisterReset(() => {
      signingOutRef.current = true
      setHosts([])
      hostsRef.current = []
      setOpenedHosts([])
      setActiveHostId(null)
      setHostNavigations({})
      setHostsError(null)
      setForegroundBanner(null)
      setNotificationNotice(null)
      pendingRouteEventRef.current = null
      activePushTokenRef.current = null
      lastSyncedSignatureRef.current = null
      setRoute('computers')
    })
    return () => onRegisterReset(null)
  }, [onRegisterReset])

  // Register the push-token unregistration hook run BEFORE Clerk sign-out.
  useEffect(() => {
    onRegisterUnregisterPush(async () => {
      signingOutRef.current = true
      const knownToken = activePushTokenRef.current
      activePushTokenRef.current = null
      lastSyncedSignatureRef.current = null
      await unregisterCurrentPushToken({
        userId,
        relay,
        store: notificationStore,
        knownToken,
        deleteLocalToken: true,
        freshAuthToken: true,
      })
    })
    return () => onRegisterUnregisterPush(null)
  }, [notificationStore, onRegisterUnregisterPush, relay, userId])

  // Create/update localized Android notification channels (iOS categories) on start and language change.
  useEffect(() => {
    void ensureAndroidNotificationChannels(t.notifications.channels).catch(() => {})
    void ensureIosNotificationCategories(t.notifications.channels).catch(() => {})
  }, [t.notifications.channels])

  // Load persisted notification preferences and perform initial passive push registration.
  useEffect(() => {
    let active = true
    void (async () => {
      const loaded = await notificationStore.getPreferences(userId)
      if (!active || signingOutRef.current) return
      prefsRef.current = loaded
      setNotificationPrefs(loaded)
      setPrefsLoaded(true)
      if (loaded.enabled) {
        await runPushSync(loaded, { requestPermission: false, surfaceError: false })
      } else {
        const perm = await Notifications.getPermissionsAsync().catch(() => null)
        if (active && perm && notificationsSupported) {
          const nextPerm = normalizePermissionState(Platform.OS, perm)
          setNotificationPermission(nextPerm)
          permissionRef.current = nextPerm
        }
      }
    })()
    return () => {
      active = false
    }
  }, [notificationStore, notificationsSupported, runPushSync, userId])

  // Re-register with the relay whenever the phone language changes while notifications are active.
  const syncedLocaleRef = useRef(locale)
  useEffect(() => {
    if (locale === syncedLocaleRef.current) return
    syncedLocaleRef.current = locale
    if (!prefsLoaded || !prefsRef.current.enabled || permissionRef.current !== 'granted') return
    const currentToken = activePushTokenRef.current
    if (
      currentToken &&
      lastSyncedSignatureRef.current === registrationSignature(currentToken, locale, prefsRef.current)
    ) {
      return
    }
    void runPushSync(prefsRef.current, {
      overrideToken: currentToken,
      requestPermission: false,
      surfaceError: false,
    })
  }, [locale, prefsLoaded, runPushSync])

  // Re-register when FCM rotates the device push token.
  useEffect(() => {
    if (!notificationsSupported) return
    const subscription = Notifications.addPushTokenListener((deviceToken) => {
      if (signingOutRef.current) return
      const newToken = extractValidPushToken(deviceToken?.data)
      if (!newToken) return
      const currentPrefs = prefsRef.current
      if (!currentPrefs.enabled || permissionRef.current !== 'granted') return
      const nextSig = registrationSignature(newToken, localeRef.current, currentPrefs)
      if (lastSyncedSignatureRef.current === nextSig) return
      void runPushSync(currentPrefs, {
        overrideToken: newToken,
        requestPermission: false,
        surfaceError: false,
      })
    })
    return () => subscription.remove()
  }, [notificationsSupported, runPushSync])

  // Listen for foreground notifications and background/cold-start notification taps.
  useEffect(() => {
    const receivedSub = Notifications.addNotificationReceivedListener((notification) => {
      const parsed = parseHostEventNotification(notification)
      if (parsed) {
        showForegroundNotification(parsed)
      }
    })
    const responseSub = Notifications.addNotificationResponseReceivedListener((response) => {
      const parsed = parseHostEventNotificationResponse(response)
      if (parsed) {
        try {
          Notifications.clearLastNotificationResponse?.()
        } catch {
          // Ignore if unsupported in the current environment.
        }
        handleNotificationResponseEvent(parsed)
      }
    })

    // Cold-start tap (app was killed when the user tapped the notification).
    try {
      const lastResponse = Notifications.getLastNotificationResponse?.()
      const parsed = parseHostEventNotificationResponse(lastResponse)
      if (parsed) {
        try {
          Notifications.clearLastNotificationResponse?.()
        } catch {
          // Ignore if unsupported.
        }
        handleNotificationResponseEvent(parsed)
      }
    } catch {
      // Ignore if unsupported in the current environment.
    }

    return () => {
      receivedSub.remove()
      responseSub.remove()
    }
  }, [handleNotificationResponseEvent, showForegroundNotification])

  // Fetch the computers list on mount and drain any pending cold-start notification tap.
  useEffect(() => {
    let active = true
    void (async () => {
      try {
        const nextHosts = await relay.listHosts()
        if (!active) return
        hostsRef.current = nextHosts
        setHosts(nextHosts)
        setHostsError(null)
      } catch (cause) {
        if (!active) return
        if (cause instanceof RelayApiError && cause.code === 'unauthorized') return
        const detail =
          cause instanceof RelayApiError && cause.code === 'unreachable'
            ? t.workspace.openErrors.unreachable
            : cause instanceof RelayApiError && cause.serverMessage
              ? cause.serverMessage
              : t.workspace.openErrors.generic
        setHostsError(detail)
      } finally {
        if (active) {
          loadingHostsRef.current = false
          setLoadingHosts(false)
          const pending = pendingRouteEventRef.current
          if (pending) {
            pendingRouteEventRef.current = null
            void routeNotificationEvent(pending)
          }
        }
      }
    })()
    return () => {
      active = false
    }
  }, [relay, routeNotificationEvent, t.workspace.openErrors.generic, t.workspace.openErrors.unreachable])

  // Contract: refresh on foreground return and every 30 s while the computers list is visible.
  // Also re-check OS notification permission on foreground return (e.g. after visiting Android Settings).
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextState) => {
      const wasBackground = appStateRef.current !== 'active'
      appStateRef.current = nextState
      if (wasBackground && nextState === 'active') {
        void loadHosts('background')
        // The system permission dialog also sends the app to the background and back; the sync that
        // asked gets the answer itself, and a newer sync here would drop its result.
        if (
          prefsRef.current.enabled &&
          notificationsSupported &&
          !signingOutRef.current &&
          permissionAsksRef.current === 0
        ) {
          void runPushSync(prefsRef.current, { requestPermission: false, surfaceError: false })
        }
      }
    })
    return () => subscription.remove()
  }, [loadHosts, notificationsSupported, runPushSync])

  useEffect(() => {
    if (route !== 'computers') return
    const timer = setInterval(() => {
      if (appStateRef.current === 'active') {
        void loadHosts('background')
      }
    }, REFRESH_INTERVAL_MS)
    return () => clearInterval(timer)
  }, [loadHosts, route])

  const openHostById = useCallback(
    (hostId: string) => {
      const match = hosts.find((item) => item.id === hostId)
      if (match && match.online) {
        openHost(match)
      } else {
        setRoute('computers')
        void loadHosts('refresh')
      }
    },
    [hosts, loadHosts, openHost],
  )

  const openSettings = useCallback(() => {
    setReturnRoute(route === 'workspace' ? 'workspace' : 'computers')
    setRoute('settings')
  }, [route])

  const handleAllowNotifications = useCallback(() => {
    void (async () => {
      const nextPrefs: NotificationPreferences = {
        ...prefsRef.current,
        enabled: true,
        permissionDismissed: false,
      }
      prefsRef.current = nextPrefs
      setNotificationPrefs(nextPrefs)
      await notificationStore.savePreferences(userId, nextPrefs)
      const outcome = await runPushSync(nextPrefs, { requestPermission: true, surfaceError: true })
      if (outcome && outcome.permission !== 'granted' && mountedRef.current) {
        const dismissed: NotificationPreferences = { ...nextPrefs, permissionDismissed: true }
        prefsRef.current = dismissed
        setNotificationPrefs(dismissed)
        await notificationStore.savePreferences(userId, dismissed)
      }
    })()
  }, [notificationStore, runPushSync, userId])

  const handleDismissNotificationPrompt = useCallback(() => {
    const nextPrefs: NotificationPreferences = {
      ...prefsRef.current,
      permissionDismissed: true,
    }
    prefsRef.current = nextPrefs
    setNotificationPrefs(nextPrefs)
    void notificationStore.savePreferences(userId, nextPrefs)
  }, [notificationStore, userId])

  const handleToggleNotifications = useCallback(
    (enabled: boolean) => {
      const nextPrefs: NotificationPreferences = {
        ...prefsRef.current,
        enabled,
        permissionDismissed: enabled ? false : prefsRef.current.permissionDismissed,
      }
      prefsRef.current = nextPrefs
      setNotificationPrefs(nextPrefs)
      void notificationStore.savePreferences(userId, nextPrefs)
      void runPushSync(nextPrefs, { requestPermission: enabled, surfaceError: true })
    },
    [notificationStore, runPushSync, userId],
  )

  const handleToggleNotificationKind = useCallback(
    (kind: PushEventKind, enabled: boolean) => {
      const nextPrefs: NotificationPreferences = {
        ...prefsRef.current,
        kinds: {
          ...prefsRef.current.kinds,
          [kind]: enabled,
        },
      }
      prefsRef.current = nextPrefs
      setNotificationPrefs(nextPrefs)
      void notificationStore.savePreferences(userId, nextPrefs)
      if (nextPrefs.enabled) {
        void runPushSync(nextPrefs, {
          overrideToken: activePushTokenRef.current,
          requestPermission: false,
          surfaceError: true,
        })
      }
    },
    [notificationStore, runPushSync, userId],
  )

  const handleOpenSystemNotificationSettings = useCallback(() => {
    void openSystemNotificationSettings().catch(() => {})
  }, [])

  // Settings › Account › Delete account, after the person confirmed twice: the relay first, then the
  // Clerk user, then a local sign-out (session/deleteAccount.ts).
  const handleDeleteAccount = useCallback(() => {
    if (deletingAccountRef.current || (signingOutRef.current && !relayAccountGoneRef.current)) return
    deletingAccountRef.current = true
    // From here on this session makes no relay call of its own (host refreshes, push registration):
    // once the relay deleted the account, a call with this session would make a new, empty account.
    signingOutRef.current = true
    setDeletingAccount(true)
    setDeleteAccountError(null)
    void (async () => {
      try {
        await performDeleteAccount({
          deleteRelayAccount: () => relay.deleteAccount(),
          deleteClerkUser: onDeleteClerkUser,
          finishSignOut: async () => {
            activePushTokenRef.current = null
            lastSyncedSignatureRef.current = null
            // The relay already forgot this phone: drop the push token here only.
            await unregisterCurrentPushToken({
              userId,
              relay,
              store: notificationStore,
              deleteLocalToken: true,
              freshAuthToken: true,
              skipRelay: true,
            }).catch(() => {})
            await onAccountDeleted()
          },
        })
      } catch (cause) {
        deletingAccountRef.current = false
        if (!mountedRef.current) return
        setDeletingAccount(false)
        const relayCause =
          cause instanceof DeleteAccountError && cause.stage === 'relay' ? cause.cause : null
        if (relayCause instanceof RelayApiError && relayCause.code === 'unauthorized') {
          // The relay client already started signing out (the session is no longer valid).
          return
        }
        // After the relay part failed, the account still exists and this session may use the relay again.
        // After Clerk failed, the relay account is already gone: stay quiet until the person tries again.
        if (cause instanceof DeleteAccountError && cause.stage === 'relay') {
          signingOutRef.current = false
        } else {
          relayAccountGoneRef.current = true
        }
        setDeleteAccountError(describeDeleteAccountError(cause, messagesRef.current))
      }
    })()
  }, [notificationStore, onAccountDeleted, onDeleteClerkUser, relay, userId])

  // Android hardware back: WebView history back -> computers list -> default app exit.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (route === 'settings') {
        setRoute(returnRoute)
        return true
      }
      if (route === 'workspace') {
        return workspaceRef.current?.handleHardwareBack() ?? true
      }
      return false
    })
    return () => sub.remove()
  }, [returnRoute, route])

  const showNotificationPrompt =
    notificationsSupported &&
    prefsLoaded &&
    notificationPrefs.enabled &&
    !notificationPrefs.permissionDismissed &&
    notificationPermission === 'undetermined'

  return (
    <View style={[styles.root, { backgroundColor: colors.surfaceCanvas }]}>
      {route === 'computers' && (
        <ComputersScreen
          hosts={hosts}
          loading={loadingHosts}
          refreshing={refreshingHosts}
          errorMessage={hostsError}
          accountLabel={accountLabel}
          signingOut={signingOut}
          showNotificationPrompt={showNotificationPrompt}
          requestingNotifications={notificationSyncing}
          notificationNotice={notificationNotice}
          onRefresh={() => void loadHosts('refresh')}
          onOpenHost={openHost}
          onOpenSettings={openSettings}
          onSignOut={() => void onRequestSignOut(false)}
          onAllowNotifications={handleAllowNotifications}
          onDismissNotificationPrompt={handleDismissNotificationPrompt}
          onDismissNotificationNotice={() => setNotificationNotice(null)}
        />
      )}

      {route === 'settings' && (
        <SettingsScreen
          accountLabel={accountLabel}
          signingOut={signingOut}
          notificationsSupported={notificationsSupported}
          notificationPermission={notificationPermission}
          notificationPrefs={notificationPrefs}
          notificationSyncing={notificationSyncing}
          notificationError={notificationError}
          onBack={() => setRoute(returnRoute)}
          onOpenComputers={() => setRoute('computers')}
          onSignOut={() => void onRequestSignOut(false)}
          onToggleNotifications={handleToggleNotifications}
          onToggleNotificationKind={handleToggleNotificationKind}
          onOpenSystemNotificationSettings={handleOpenSystemNotificationSettings}
          deletingAccount={deletingAccount}
          deleteAccountError={deleteAccountError}
          onDeleteAccount={handleDeleteAccount}
        />
      )}

      {!signingOut && openedHosts.length > 0 && (
        <HostWorkspace
          ref={workspaceRef}
          visible={route === 'workspace'}
          userId={userId}
          hosts={hosts}
          openedHosts={openedHosts}
          activeHostId={activeHostId}
          hostNavigations={hostNavigations}
          relay={relay}
          pairedStore={pairedStore}
          relayOrigins={relayOrigins}
          deviceName={deviceName}
          onSelectHost={openHost}
          onSelectHostById={openHostById}
          onBackToComputers={() => setRoute('computers')}
          onOpenSettings={openSettings}
          onRefreshHosts={() => void loadHosts('background')}
        />
      )}

      {!signingOut && foregroundBanner && (
        <NotificationBanner
          event={foregroundBanner}
          onPress={(event) => void routeNotificationEvent(event)}
          onDismiss={() => setForegroundBanner(null)}
        />
      )}
    </View>
  )
}

export function AppShell() {
  const { colors } = useTheme()
  const { isLoaded, isSignedIn, userId, getToken, signOut } = useAuth()
  const { user } = useUser()

  const pairedStore = useMemo(() => createPairedStore(), [])
  const notificationStore = useMemo(() => createNotificationPreferencesStore(), [])
  const [signingOut, setSigningOut] = useState(false)
  const [sessionExpired, setSessionExpired] = useState(false)
  const [accountDeleted, setAccountDeleted] = useState(false)
  const signingOutRef = useRef(false)
  const resetSignedInStateRef = useRef<(() => void) | null>(null)
  const unregisterPushRef = useRef<(() => Promise<void>) | null>(null)

  const handleRegisterReset = useCallback((reset: (() => void) | null) => {
    resetSignedInStateRef.current = reset
  }, [])

  const handleRegisterUnregisterPush = useCallback((unregister: (() => Promise<void>) | null) => {
    unregisterPushRef.current = unregister
  }, [])

  const handleRequestSignOut = useCallback(
    async (expired: boolean) => {
      if (signingOutRef.current) return
      signingOutRef.current = true
      setSigningOut(true)
      setSessionExpired(expired)
      setAccountDeleted(false)
      try {
        await performSignOut({
          userId,
          pairedStore,
          unregisterPushNotifications: async () => {
            await unregisterPushRef.current?.()
          },
          clearInMemoryState: () => {
            resetSignedInStateRef.current?.()
          },
          clearWebViewCookies: clearWebViewSessionData,
          clerkSignOut: async () => {
            await signOut()
          },
        })
      } catch {
        // Local paired markers, push token, and WebView cookies were cleared; ignore non-fatal errors.
      } finally {
        signingOutRef.current = false
        setSigningOut(false)
      }
    },
    [pairedStore, signOut, userId],
  )

  const handleDeleteClerkUser = useCallback(async () => {
    if (!user) throw new Error('No signed-in Clerk user to delete')
    await user.delete()
  }, [user])

  // After the account was deleted: the same local cleanup as a sign-out, without the relay call that
  // unregisters the push token (the relay already forgot this phone).
  const handleAccountDeleted = useCallback(async () => {
    signingOutRef.current = true
    setSigningOut(true)
    setSessionExpired(false)
    setAccountDeleted(true)
    try {
      await performSignOut({
        userId,
        pairedStore,
        clearInMemoryState: () => {
          resetSignedInStateRef.current?.()
        },
        clearWebViewCookies: clearWebViewSessionData,
        clerkSignOut: async () => {
          await signOut()
        },
      })
    } catch {
      // The Clerk user is gone already, which also ends its session; ignore what could not be cleared.
    } finally {
      signingOutRef.current = false
      setSigningOut(false)
    }
  }, [pairedStore, signOut, userId])

  const fetchClerkToken = useCallback(
    async (options?: { skipCache?: boolean }) => getToken({ skipCache: options?.skipCache }),
    [getToken],
  )

  if (!isLoaded) {
    return (
      <View style={[styles.centered, { backgroundColor: colors.surfaceCanvas }]}>
        <ActivityIndicator size="large" color={colors.blue} />
      </View>
    )
  }

  if (!isSignedIn || !userId) {
    return <SignInScreen sessionExpired={sessionExpired} accountDeleted={accountDeleted} />
  }

  const accountLabel =
    user?.primaryEmailAddress?.emailAddress ??
    user?.fullName ??
    user?.username ??
    userId

  return (
    <SignedInShell
      key={userId}
      userId={userId}
      accountLabel={accountLabel}
      pairedStore={pairedStore}
      notificationStore={notificationStore}
      getToken={fetchClerkToken}
      signingOut={signingOut}
      onRegisterReset={handleRegisterReset}
      onRegisterUnregisterPush={handleRegisterUnregisterPush}
      onRequestSignOut={handleRequestSignOut}
      onDeleteClerkUser={handleDeleteClerkUser}
      onAccountDeleted={handleAccountDeleted}
    />
  )
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
})
