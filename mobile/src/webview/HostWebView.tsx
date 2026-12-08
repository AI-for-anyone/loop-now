import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react'
import { ActivityIndicator, Linking, Platform, Pressable, StyleSheet, Text, View } from 'react-native'
import {
  WebView,
  type WebViewMessageEvent,
  type WebViewNavigation,
} from 'react-native-webview'
import type {
  ShouldStartLoadRequest,
  WebViewHttpErrorEvent,
  WebViewOpenWindowEvent,
  WebViewProgressEvent,
} from 'react-native-webview/lib/WebViewTypes'
import { getAppVersion } from '../config/env'
import { useI18n, type Messages } from '../i18n'
import { sanitizeNotificationPath } from '../notifications/routing'
import type { RelayClient } from '../relay/client'
import type { RelayApiError, RelayHost } from '../relay/types'
import {
  hostConsoleUrl,
  recordPairingConfirmed,
  recoverFromUnauthenticated,
  resolveOpenComputer,
} from '../session/openFlow'
import type { PairedStore } from '../session/pairedStore'
import { useTheme } from '../theme/useTheme'
import { classifyWebViewUrl, isSubframeUrlAllowed } from './allowlist'
import {
  buildWebViewApplicationName,
  parseWebViewBridgeMessage,
  WEBVIEW_BRIDGE_SCRIPT,
} from './bridge'

export interface HostTargetNavigation {
  path: string
  seq: number
}

export interface HostWebViewHandle {
  canGoBack: () => boolean
  goBack: () => boolean
  reload: () => void
}

export interface HostWebViewProps {
  userId: string
  host: RelayHost
  relay: Pick<RelayClient, 'openHost'>
  pairedStore: PairedStore
  relayOrigins: string[]
  deviceName: string
  targetNavigation?: HostTargetNavigation | null
  onRequestSwitchHost: (hostId: string) => void
  onBackToComputers: () => void
  onHostsChanged: () => void
  // The console's phone top bar: shown or not and its colour; null when a new document loads and has not said yet.
  onPhoneBar?: (bar: PhoneBarState | null) => void
  onOpenSettings?: () => void
}

export interface PhoneBarState {
  shown: boolean
  background: string | null
}

type LoadPhase =
  | { kind: 'opening'; repairing: boolean }
  | { kind: 'ready'; uri: string; mode: 'direct' | 'pair'; loadId: number }
  | { kind: 'error'; title: string; detail: string }

function describeOpenRelayError(error: RelayApiError, t: Messages): string {
  switch (error.code) {
    case 'host_offline':
      return t.workspace.openErrors.offline
    case 'not_found':
      return t.workspace.openErrors.notFound
    case 'host_refused':
      return t.workspace.openErrors.refused
    case 'host_outdated':
      return t.workspace.openErrors.outdated
    case 'host_timeout':
      return t.workspace.openErrors.timeout
    case 'not_configured':
      return t.workspace.openErrors.notConfigured
    case 'unauthorized':
      return t.workspace.openErrors.unauthorized
    case 'unreachable':
      return t.workspace.openErrors.unreachable
    default:
      return error.serverMessage || t.workspace.openErrors.generic
  }
}

export const HostWebView = forwardRef<HostWebViewHandle, HostWebViewProps>(function HostWebView(
  {
    userId,
    host,
    relay,
    pairedStore,
    relayOrigins,
    deviceName,
    targetNavigation,
    onRequestSwitchHost,
    onBackToComputers,
    onHostsChanged,
    onPhoneBar,
    onOpenSettings,
  },
  ref,
) {
  const { colors, radii } = useTheme()
  const { t } = useI18n()

  // react-native-webview 14.0.1 defaults generic P = undefined, which turns WebViewProps & P into never under strict TS.
  const webViewRef = useRef<WebView<object> | null>(null)
  const canGoBackRef = useRef(false)
  const repairingRef = useRef(false)
  const retriedRepairRef = useRef(false)
  const loadCounterRef = useRef(0)
  const latestHostRef = useRef(host)
  const latestRelayRef = useRef(relay)
  const latestMessagesRef = useRef(t)
  const latestOnHostsChangedRef = useRef(onHostsChanged)
  const initialSafePath = targetNavigation ? sanitizeNotificationPath(targetNavigation.path) : '/'
  const pendingPathRef = useRef<string | null>(initialSafePath !== '/' ? initialSafePath : null)
  const lastAppliedNavSeqRef = useRef<number>(targetNavigation?.seq ?? 0)

  useEffect(() => {
    latestHostRef.current = host
    latestRelayRef.current = relay
    latestMessagesRef.current = t
    latestOnHostsChangedRef.current = onHostsChanged
  }, [host, onHostsChanged, relay, t])

  const [phase, setPhase] = useState<LoadPhase>({ kind: 'opening', repairing: false })
  const [webLoading, setWebLoading] = useState(true)
  const [externalError, setExternalError] = useState<string | null>(null)
  const phaseKindRef = useRef<LoadPhase['kind']>('opening')
  const phaseModeRef = useRef<'direct' | 'pair' | null>(null)
  // True from loading a pairing page until the bridge reports its new session as authenticated.
  // phaseModeRef turns 'direct' earlier, when the pair page routes away from /pair.
  const pairLoadPendingRef = useRef(false)

  const hostLabel = host.name?.trim() || host.hostname

  const openFresh = useCallback(
    async (forceRepair: boolean, pathOverride?: string | null) => {
      const currentHost = latestHostRef.current
      const currentRelay = latestRelayRef.current
      const currentT = latestMessagesRef.current
      const effectivePath = sanitizeNotificationPath(
        pathOverride !== undefined ? pathOverride : (pendingPathRef.current ?? '/'),
      )
      pendingPathRef.current = effectivePath !== '/' ? effectivePath : null
      phaseKindRef.current = 'opening'
      setPhase({ kind: 'opening', repairing: forceRepair })
      phaseModeRef.current = null
      setWebLoading(true)
      setExternalError(null)
      if (!forceRepair) {
        retriedRepairRef.current = false
      }
      try {
        const outcome = await resolveOpenComputer({
          userId,
          host: currentHost,
          relay: currentRelay,
          pairedStore,
          deviceName,
          initialPath: effectivePath,
          forceRepair,
        })
        if (outcome.ok) {
          loadCounterRef.current += 1
          phaseKindRef.current = 'ready'
          phaseModeRef.current = outcome.mode
          pairLoadPendingRef.current = outcome.mode === 'pair'
          setPhase({
            kind: 'ready',
            uri: outcome.url,
            mode: outcome.mode,
            loadId: loadCounterRef.current,
          })
          return
        }
        phaseKindRef.current = 'error'
        if (outcome.reason === 'offline') {
          setPhase({
            kind: 'error',
            title: currentT.workspace.openErrorTitle,
            detail: currentT.workspace.openErrors.offline,
          })
          return
        }
        if (outcome.reason === 'relay_error') {
          if (outcome.error.code === 'not_found' || outcome.error.code === 'host_offline') {
            latestOnHostsChangedRef.current()
          }
          setPhase({
            kind: 'error',
            title: currentT.workspace.openErrorTitle,
            detail: describeOpenRelayError(outcome.error, currentT),
          })
          return
        }
        setPhase({
          kind: 'error',
          title: currentT.workspace.openErrorTitle,
          detail: currentT.workspace.openErrors.generic,
        })
      } catch {
        phaseKindRef.current = 'error'
        setPhase({
          kind: 'error',
          title: currentT.workspace.openErrorTitle,
          detail: currentT.workspace.openErrors.generic,
        })
      }
    },
    [deviceName, pairedStore, userId],
  )

  // Only initiate a fresh open when the host identity or hostname changes, never on 30 s list refreshes.
  useEffect(() => {
    void openFresh(false)
  }, [host.id, host.hostname, openFresh])

  // Apply deep-link navigations from notification taps when this host is already mounted.
  useEffect(() => {
    if (!targetNavigation || targetNavigation.seq === lastAppliedNavSeqRef.current) return
    lastAppliedNavSeqRef.current = targetNavigation.seq
    const nextPath = sanitizeNotificationPath(targetNavigation.path)
    pendingPathRef.current = nextPath !== '/' ? nextPath : null
    if (phaseKindRef.current === 'error') {
      void openFresh(false, nextPath)
      return
    }
    if (phaseKindRef.current === 'ready' && phaseModeRef.current === 'direct') {
      // A new document also flushes a just-paired session cookie on Android.
      pairLoadPendingRef.current = false
      loadCounterRef.current += 1
      setWebLoading(true)
      setPhase({
        kind: 'ready',
        uri: hostConsoleUrl(latestHostRef.current.hostname, nextPath),
        mode: 'direct',
        loadId: loadCounterRef.current,
      })
    }
  }, [openFresh, targetNavigation])

  const triggerRepair = useCallback(async () => {
    if (repairingRef.current) return
    repairingRef.current = true
    const currentHost = latestHostRef.current
    const currentRelay = latestRelayRef.current
    const currentT = latestMessagesRef.current
    phaseKindRef.current = 'opening'
    setPhase({ kind: 'opening', repairing: true })
    phaseModeRef.current = null
    setWebLoading(true)
    try {
      const outcome = await recoverFromUnauthenticated({
        userId,
        host: currentHost,
        relay: currentRelay,
        pairedStore,
        deviceName,
        alreadyRetriedRepair: retriedRepairRef.current,
      })
      retriedRepairRef.current = true
      if (outcome.ok) {
        loadCounterRef.current += 1
        phaseKindRef.current = 'ready'
        phaseModeRef.current = outcome.mode
        pairLoadPendingRef.current = outcome.mode === 'pair'
        setPhase({
          kind: 'ready',
          uri: outcome.url,
          mode: outcome.mode,
          loadId: loadCounterRef.current,
        })
        return
      }
      phaseKindRef.current = 'error'
      if (outcome.reason === 'relay_error') {
        if (outcome.error.code === 'not_found' || outcome.error.code === 'host_offline') {
          latestOnHostsChangedRef.current()
        }
        setPhase({
          kind: 'error',
          title: currentT.workspace.openErrorTitle,
          detail: describeOpenRelayError(outcome.error, currentT),
        })
        return
      }
      setPhase({
        kind: 'error',
        title: currentT.workspace.openErrorTitle,
        detail:
          outcome.reason === 'offline'
            ? currentT.workspace.openErrors.offline
            : currentT.workspace.openErrors.generic,
      })
    } finally {
      repairingRef.current = false
    }
  }, [deviceName, pairedStore, userId])

  useImperativeHandle(
    ref,
    () => ({
      canGoBack: () => canGoBackRef.current,
      goBack: () => {
        if (!canGoBackRef.current || !webViewRef.current) return false
        webViewRef.current.goBack()
        return true
      },
      reload: () => {
        if (phase.kind === 'error') {
          void openFresh(false)
          return
        }
        webViewRef.current?.reload()
      },
    }),
    [openFresh, phase.kind],
  )

  const handleUrlDecision = useCallback(
    (url: string): boolean => {
      const decision = classifyWebViewUrl(url, host.hostname, relayOrigins)
      if (decision.kind === 'allow') {
        return true
      }
      if (decision.kind === 'relay-open') {
        if (decision.hostId === host.id) {
          void triggerRepair()
        } else {
          onRequestSwitchHost(decision.hostId)
        }
        return false
      }
      if (decision.kind === 'external') {
        void Linking.openURL(decision.url).catch(() => {
          setExternalError(t.workspace.externalLinkFailed)
        })
        return false
      }
      return false
    },
    [host.hostname, host.id, onRequestSwitchHost, relayOrigins, t.workspace.externalLinkFailed, triggerRepair],
  )

  const handleShouldStartLoad = useCallback(
    (request: ShouldStartLoadRequest): boolean => {
      // iOS also asks about frames inside the page (Android only about the page itself). The page
      // chose to embed them: they load in place, never in the browser or as another computer.
      if (request.isTopFrame === false) {
        return isSubframeUrlAllowed(request.url)
      }
      return handleUrlDecision(request.url)
    },
    [handleUrlDecision],
  )

  const handleOpenWindow = useCallback(
    (event: WebViewOpenWindowEvent) => {
      const targetUrl = event.nativeEvent.targetUrl
      if (!targetUrl) return
      handleUrlDecision(targetUrl)
    },
    [handleUrlDecision],
  )

  // authenticated: the bridge saw the console's context load. Without it (the pair page routing
  // away from /pair), only mark the session paired: the deferred path and the Android cookie flush
  // wait for the bridge, which may report after that navigation change.
  const confirmPairedSession = useCallback(
    (authenticated: boolean) => {
      retriedRepairRef.current = false
      phaseModeRef.current = 'direct'
      void recordPairingConfirmed(userId, latestHostRef.current, pairedStore)
      if (!authenticated) return

      const fromPairPage = pairLoadPendingRef.current
      pairLoadPendingRef.current = false
      const deferredPath = pendingPathRef.current
      pendingPathRef.current = null
      if (!fromPairPage) return

      if (deferredPath && deferredPath !== '/') {
        // PairPage lands on "/" after redeeming the code; navigate to the deep-linked path now.
        // Loading a new document also triggers onPageFinished on Android to flush the cookie.
        loadCounterRef.current += 1
        phaseKindRef.current = 'ready'
        setWebLoading(true)
        setPhase({
          kind: 'ready',
          uri: hostConsoleUrl(latestHostRef.current.hostname, deferredPath),
          mode: 'direct',
          loadId: loadCounterRef.current,
        })
        return
      }

      // On Android, react-native-webview calls CookieManager.flush() in onPageFinished.
      // PairPage redeems the pairing code via fetch() and routes client-side to "/", so reload once
      // after pairing is authenticated to ensure the HttpOnly device-session cookie is flushed to disk.
      if (Platform.OS === 'android') {
        webViewRef.current?.reload()
      }
    },
    [pairedStore, userId],
  )

  const handleNavigationChange = useCallback(
    (navState: WebViewNavigation) => {
      canGoBackRef.current = Boolean(navState.canGoBack)
      if (!navState.url) return
      try {
        const parsed = new URL(navState.url)
        const sameHost =
          parsed.protocol === 'https:' &&
          parsed.hostname.toLowerCase() === host.hostname.toLowerCase()
        if (sameHost && parsed.pathname !== '/pair' && !navState.loading && phaseModeRef.current === 'pair') {
          confirmPairedSession(false)
        }
      } catch {
        // Ignore non-URL navigation states.
      }
    },
    [confirmPairedSession, host.hostname],
  )

  // The latest phone-bar callback, read when a message comes or a new document loads (the parent may pass a new one each render).
  const onPhoneBarRef = useRef(onPhoneBar)
  useEffect(() => {
    onPhoneBarRef.current = onPhoneBar
  }, [onPhoneBar])

  const handleBridgeMessage = useCallback(
    (event: WebViewMessageEvent) => {
      const msg = parseWebViewBridgeMessage(event.nativeEvent.data)
      if (!msg) return
      if (msg.type === 'authenticated') {
        confirmPairedSession(true)
      } else if (msg.type === 'unauthenticated') {
        void triggerRepair()
      } else if (msg.type === 'phone-bar') {
        onPhoneBarRef.current?.({ shown: msg.shown, background: msg.background })
      } else if (msg.type === 'show-computers') {
        onBackToComputers()
      } else if (msg.type === 'open-settings') {
        onOpenSettings?.()
      } else if (msg.type === 'reload') {
        onPhoneBarRef.current?.(null)
        webViewRef.current?.reload()
      }
    },
    [confirmPairedSession, onBackToComputers, onOpenSettings, triggerRepair],
  )

  // A new console document is loading: until it says otherwise, the app shows its own header (an older console has no bar).
  const readyLoadId = phase.kind === 'ready' ? phase.loadId : null
  useEffect(() => {
    if (readyLoadId !== null) onPhoneBarRef.current?.(null)
  }, [readyLoadId])

  if (phase.kind === 'opening') {
    return (
      <View style={[styles.centered, { backgroundColor: colors.surfaceCanvas }]}>
        <ActivityIndicator size="large" color={colors.blue} />
        <Text style={[styles.statusTitle, { color: colors.ink }]}>
          {t.workspace.openingTitle(hostLabel)}
        </Text>
        <Text style={[styles.statusBody, { color: colors.ink500 }]}>
          {phase.repairing ? t.workspace.repairingBody : t.workspace.openingBody}
        </Text>
      </View>
    )
  }

  if (phase.kind === 'error') {
    return (
      <View style={[styles.centered, { backgroundColor: colors.surfaceCanvas }]}>
        <View
          testID="host-open-error"
          style={[
            styles.errorCard,
            {
              backgroundColor: colors.surfaceElevated,
              borderColor: colors.hairlineStrong,
              borderRadius: radii.panel,
            },
          ]}
        >
          <Text style={[styles.errorTitle, { color: colors.ink }]}>{phase.title}</Text>
          <Text style={[styles.errorBody, { color: colors.ink700 }]}>{phase.detail}</Text>
          <View style={styles.errorActions}>
            <Pressable
              testID="host-error-retry"
              accessibilityRole="button"
              onPress={() => void openFresh(false)}
              style={({ pressed }) => [
                styles.primaryButton,
                {
                  backgroundColor: pressed ? colors.ctaPressed : colors.ctaBg,
                  borderRadius: radii.ticket,
                },
              ]}
            >
              <Text style={[styles.primaryButtonText, { color: colors.ctaFg }]}>
                {t.workspace.tryAgain}
              </Text>
            </Pressable>
            <Pressable
              testID="host-error-back"
              accessibilityRole="button"
              onPress={onBackToComputers}
              style={({ pressed }) => [
                styles.secondaryButton,
                {
                  backgroundColor: pressed ? colors.surfaceHover : colors.surfaceControl,
                  borderColor: colors.hairlineStrong,
                  borderRadius: radii.ticket,
                },
              ]}
            >
              <Text style={[styles.secondaryButtonText, { color: colors.ink }]}>
                {t.workspace.backToComputers}
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
    )
  }

  return (
    <View style={[styles.container, { backgroundColor: colors.surfaceCanvas }]}>
      {externalError && (
        <View
          style={[
            styles.toast,
            { backgroundColor: colors.tintRed, borderBottomColor: colors.red },
          ]}
        >
          <Text style={[styles.toastText, { color: colors.redText }]}>{externalError}</Text>
          <Pressable onPress={() => setExternalError(null)}>
            <Text style={[styles.toastDismiss, { color: colors.redText }]}>✕</Text>
          </Pressable>
        </View>
      )}

      <WebView<object>
        key={`${host.id}-${phase.loadId}`}
        ref={webViewRef}
        source={{ uri: phase.uri }}
        applicationNameForUserAgent={buildWebViewApplicationName(getAppVersion())}
        originWhitelist={['https://*']}
        allowFileAccess={false}
        allowFileAccessFromFileURLs={false}
        allowUniversalAccessFromFileURLs={false}
        mixedContentMode="never"
        sharedCookiesEnabled
        thirdPartyCookiesEnabled={false}
        domStorageEnabled
        javaScriptEnabled
        setSupportMultipleWindows
        // iOS has no back button: an edge swipe goes back in the console's history, as Back does on
        // Android.
        allowsBackForwardNavigationGestures
        injectedJavaScriptBeforeContentLoaded={WEBVIEW_BRIDGE_SCRIPT}
        injectedJavaScriptBeforeContentLoadedForMainFrameOnly
        onShouldStartLoadWithRequest={handleShouldStartLoad}
        onOpenWindow={handleOpenWindow}
        onNavigationStateChange={handleNavigationChange}
        onMessage={handleBridgeMessage}
        // Drive the loading bar from load progress (not onLoadStart): on Android,
        // RNCWebViewClient.doUpdateVisitedHistory dispatches onLoadStart for SPA pushState/replaceState
        // with no following onLoadEnd, which otherwise leaves the loading bar stuck on.
        onLoadProgress={(event: WebViewProgressEvent) => {
          setWebLoading(event.nativeEvent.progress < 1)
        }}
        onLoadEnd={() => setWebLoading(false)}
        onHttpError={(event: WebViewHttpErrorEvent) => {
          const status = event.nativeEvent.statusCode
          if (status === 401) {
            void triggerRepair()
          }
        }}
        onError={() => {
          setWebLoading(false)
          phaseKindRef.current = 'error'
          setPhase({
            kind: 'error',
            title: t.workspace.webviewErrorTitle,
            detail: t.workspace.webviewErrorBody,
          })
        }}
        style={styles.webview}
      />

      {webLoading && (
        <View
          testID="webview-loading-bar"
          pointerEvents="none"
          style={[styles.loadingBar, { backgroundColor: colors.blue }]}
        />
      )}
    </View>
  )
})

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  webview: {
    flex: 1,
    backgroundColor: 'transparent',
  },
  centered: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 24,
    gap: 12,
  },
  statusTitle: {
    fontSize: 17,
    fontWeight: '700',
    textAlign: 'center',
  },
  statusBody: {
    fontSize: 14.5,
    textAlign: 'center',
    lineHeight: 21,
  },
  errorCard: {
    width: '100%',
    maxWidth: 380,
    borderWidth: 1,
    padding: 20,
    gap: 10,
  },
  errorTitle: {
    fontSize: 17,
    fontWeight: '700',
  },
  errorBody: {
    fontSize: 14.5,
    lineHeight: 21,
  },
  errorActions: {
    marginTop: 8,
    gap: 8,
  },
  primaryButton: {
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryButtonText: {
    fontSize: 15,
    fontWeight: '600',
  },
  secondaryButton: {
    height: 42,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryButtonText: {
    fontSize: 14.5,
    fontWeight: '600',
  },
  loadingBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 2,
  },
  toast: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderBottomWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  toastText: {
    flex: 1,
    fontSize: 13.5,
  },
  toastDismiss: {
    fontSize: 15,
    fontWeight: '700',
    paddingHorizontal: 4,
  },
})
