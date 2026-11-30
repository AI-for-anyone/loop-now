import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  AppState,
  BackHandler,
  StyleSheet,
  View,
} from 'react-native'
import * as Device from 'expo-device'
import { useAuth, useUser } from '@clerk/expo'
import { SignInScreen } from '../auth/SignInScreen'
import { getRelayAllowedOrigins, getRelayBaseUrl } from '../config/env'
import { useI18n } from '../i18n'
import { createRelayClient } from '../relay/client'
import { formatDeviceName } from '../relay/deviceName'
import { RelayApiError, type RelayHost } from '../relay/types'
import { createPairedStore, type PairedStore } from '../session/pairedStore'
import { performSignOut } from '../session/signOut'
import { useTheme } from '../theme/useTheme'
import { HostWorkspace, type HostWorkspaceHandle } from '../webview/HostWorkspace'
import { clearWebViewSessionData } from '../webview/webViewSession'
import { ComputersScreen } from './ComputersScreen'
import { SettingsScreen } from './SettingsScreen'

type RouteName = 'computers' | 'workspace' | 'settings'

const REFRESH_INTERVAL_MS = 30_000

interface SignedInShellProps {
  userId: string
  accountLabel: string
  pairedStore: PairedStore
  getToken: (options?: { skipCache?: boolean }) => Promise<string | null>
  signingOut: boolean
  onRegisterReset: (reset: (() => void) | null) => void
  onRequestSignOut: (expired: boolean) => Promise<void>
}

function SignedInShell({
  userId,
  accountLabel,
  pairedStore,
  getToken,
  signingOut,
  onRegisterReset,
  onRequestSignOut,
}: SignedInShellProps) {
  const { colors } = useTheme()
  const { t } = useI18n()

  const relayBaseUrl = useMemo(() => getRelayBaseUrl(), [])
  const relayOrigins = useMemo(() => getRelayAllowedOrigins(relayBaseUrl), [relayBaseUrl])
  const deviceName = useMemo(() => formatDeviceName(Device.modelName), [])

  const [route, setRoute] = useState<RouteName>('computers')
  const [returnRoute, setReturnRoute] = useState<'computers' | 'workspace'>('computers')
  const [hosts, setHosts] = useState<RelayHost[]>([])
  const [openedHosts, setOpenedHosts] = useState<RelayHost[]>([])
  const [activeHostId, setActiveHostId] = useState<string | null>(null)
  const [loadingHosts, setLoadingHosts] = useState(true)
  const [refreshingHosts, setRefreshingHosts] = useState(false)
  const [hostsError, setHostsError] = useState<string | null>(null)

  const workspaceRef = useRef<HostWorkspaceHandle | null>(null)
  const initialState = AppState.currentState
  const appStateRef = useRef<string>(
    initialState === 'background' || initialState === 'inactive' ? initialState : 'active',
  )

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

  const loadHosts = useCallback(
    async (mode: 'initial' | 'refresh' | 'background') => {
      if (mode === 'refresh') setRefreshingHosts(true)
      try {
        const nextHosts = await relay.listHosts()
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
        if (mode === 'initial') setLoadingHosts(false)
        if (mode === 'refresh') setRefreshingHosts(false)
      }
    },
    [relay, t.workspace.openErrors.generic, t.workspace.openErrors.unreachable],
  )

  // Clear hosts and unmount mounted WebViews as soon as sign-out begins.
  useEffect(() => {
    onRegisterReset(() => {
      setHosts([])
      setOpenedHosts([])
      setActiveHostId(null)
      setHostsError(null)
      setRoute('computers')
    })
    return () => onRegisterReset(null)
  }, [onRegisterReset])

  // Fetch the computers list on mount.
  useEffect(() => {
    let active = true
    void (async () => {
      try {
        const nextHosts = await relay.listHosts()
        if (!active) return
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
        if (active) setLoadingHosts(false)
      }
    })()
    return () => {
      active = false
    }
  }, [relay, t.workspace.openErrors.generic, t.workspace.openErrors.unreachable])

  // Contract: refresh on foreground return and every 30 s while the computers list is visible.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextState) => {
      const wasBackground = appStateRef.current !== 'active'
      appStateRef.current = nextState
      if (wasBackground && nextState === 'active') {
        void loadHosts('background')
      }
    })
    return () => subscription.remove()
  }, [loadHosts])

  useEffect(() => {
    if (route !== 'computers') return
    const timer = setInterval(() => {
      if (appStateRef.current === 'active') {
        void loadHosts('background')
      }
    }, REFRESH_INTERVAL_MS)
    return () => clearInterval(timer)
  }, [loadHosts, route])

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
          onRefresh={() => void loadHosts('refresh')}
          onOpenHost={openHost}
          onOpenSettings={openSettings}
          onSignOut={() => void onRequestSignOut(false)}
        />
      )}

      {route === 'settings' && (
        <SettingsScreen
          accountLabel={accountLabel}
          signingOut={signingOut}
          onBack={() => setRoute(returnRoute)}
          onOpenComputers={() => setRoute('computers')}
          onSignOut={() => void onRequestSignOut(false)}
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
    </View>
  )
}

export function AppShell() {
  const { colors } = useTheme()
  const { isLoaded, isSignedIn, userId, getToken, signOut } = useAuth()
  const { user } = useUser()

  const pairedStore = useMemo(() => createPairedStore(), [])
  const [signingOut, setSigningOut] = useState(false)
  const [sessionExpired, setSessionExpired] = useState(false)
  const signingOutRef = useRef(false)
  const resetSignedInStateRef = useRef<(() => void) | null>(null)

  const handleRegisterReset = useCallback((reset: (() => void) | null) => {
    resetSignedInStateRef.current = reset
  }, [])

  const handleRequestSignOut = useCallback(
    async (expired: boolean) => {
      if (signingOutRef.current) return
      signingOutRef.current = true
      setSigningOut(true)
      setSessionExpired(expired)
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
        // Local paired markers and WebView cookies were cleared; ignore non-fatal Clerk sign-out errors.
      } finally {
        signingOutRef.current = false
        setSigningOut(false)
      }
    },
    [pairedStore, signOut, userId],
  )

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
    return <SignInScreen sessionExpired={sessionExpired} />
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
      getToken={fetchClerkToken}
      signingOut={signingOut}
      onRegisterReset={handleRegisterReset}
      onRequestSignOut={handleRequestSignOut}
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
