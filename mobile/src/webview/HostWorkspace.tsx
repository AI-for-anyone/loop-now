import {
  forwardRef,
  useCallback,
  useImperativeHandle,
  useRef,
  useState,
} from 'react'
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { StatusBar } from 'expo-status-bar'
import { formatLastSeen, useI18n } from '../i18n'
import type { RelayClient } from '../relay/client'
import type { RelayHost } from '../relay/types'
import type { PairedStore } from '../session/pairedStore'
import { useTheme } from '../theme/useTheme'
import { isDarkColor } from './bridge'
import {
  HostWebView,
  type HostTargetNavigation,
  type HostWebViewHandle,
  type PhoneBarState,
} from './HostWebView'

export interface HostWorkspaceHandle {
  handleHardwareBack: () => boolean
}

export interface HostWorkspaceProps {
  visible: boolean
  userId: string
  hosts: RelayHost[]
  openedHosts: RelayHost[]
  activeHostId: string | null
  hostNavigations?: Readonly<Record<string, HostTargetNavigation>>
  relay: Pick<RelayClient, 'openHost'>
  pairedStore: PairedStore
  relayOrigins: string[]
  deviceName: string
  onSelectHost: (host: RelayHost) => void
  onSelectHostById: (hostId: string) => void
  onBackToComputers: () => void
  onOpenSettings: () => void
  onRefreshHosts: () => void
}

export const HostWorkspace = forwardRef<HostWorkspaceHandle, HostWorkspaceProps>(
  function HostWorkspace(
    {
      visible,
      userId,
      hosts,
      openedHosts,
      activeHostId,
      hostNavigations,
      relay,
      pairedStore,
      relayOrigins,
      deviceName,
      onSelectHost,
      onSelectHostById,
      onBackToComputers,
      onOpenSettings,
      onRefreshHosts,
    },
    ref,
  ) {
    const { colors, radii } = useTheme()
    const { t } = useI18n()
    const [switcherOpen, setSwitcherOpen] = useState(false)
    const [offlineHint, setOfflineHint] = useState<string | null>(null)
    const webViewRefs = useRef<Map<string, HostWebViewHandle>>(new Map())
    // Per computer: whether its console draws its own phone top bar. Then the app's header steps aside (one bar, not two), and the
    // status bar area takes the console bar's colour; the app's actions are in the console's computer sheet.
    const [phoneBars, setPhoneBars] = useState<Readonly<Record<string, PhoneBarState>>>({})
    const setPhoneBar = useCallback((hostId: string, bar: PhoneBarState | null) => {
      setPhoneBars((current) => {
        if (bar === null) {
          if (!(hostId in current)) return current
          const next = { ...current }
          delete next[hostId]
          return next
        }
        const previous = current[hostId]
        if (previous && previous.shown === bar.shown && previous.background === bar.background) return current
        return { ...current, [hostId]: bar }
      })
    }, [])

    const activeHost =
      openedHosts.find((item) => item.id === activeHostId) ??
      hosts.find((item) => item.id === activeHostId) ??
      null
    const activeBar = activeHostId ? phoneBars[activeHostId] : undefined
    const consoleBar = activeBar?.shown === true
    const barBackground = consoleBar && activeBar?.background ? activeBar.background : colors.headerBg

    const displayNameOf = (host: RelayHost | null): string =>
      host ? host.name?.trim() || t.computers.unnamed : t.computers.title

    const handleHardwareBack = useCallback((): boolean => {
      if (switcherOpen) {
        setSwitcherOpen(false)
        setOfflineHint(null)
        return true
      }
      if (activeHostId) {
        const handle = webViewRefs.current.get(activeHostId)
        if (handle?.canGoBack()) {
          handle.goBack()
          return true
        }
      }
      onBackToComputers()
      return true
    }, [activeHostId, onBackToComputers, switcherOpen])

    useImperativeHandle(ref, () => ({ handleHardwareBack }), [handleHardwareBack])

    const handleReload = () => {
      if (!activeHostId) return
      webViewRefs.current.get(activeHostId)?.reload()
    }

    const handleOpenSwitcher = () => {
      setOfflineHint(null)
      setSwitcherOpen(true)
      onRefreshHosts()
    }

    const handlePickComputer = (host: RelayHost) => {
      if (!host.online) {
        setOfflineHint(t.computers.offlineAlertBody(displayNameOf(host)))
        return
      }
      setOfflineHint(null)
      setSwitcherOpen(false)
      onSelectHost(host)
    }

    return (
      <View
        style={[
          styles.wrapper,
          !visible && styles.hiddenWrapper,
          { backgroundColor: colors.surfaceCanvas },
        ]}
        pointerEvents={visible ? 'auto' : 'none'}
      >
        {visible && consoleBar && activeBar?.background && (
          <StatusBar style={isDarkColor(activeBar.background) ? 'light' : 'dark'} />
        )}
        <SafeAreaView
          style={[styles.safe, { backgroundColor: barBackground }]}
        >
          {!consoleBar && (
          <View
            testID="workspace-header"
            style={[
              styles.header,
              {
                backgroundColor: colors.headerBg,
              },
            ]}
          >
            <Pressable
              testID="workspace-back-button"
              accessibilityRole="button"
              accessibilityLabel={t.workspace.backToComputers}
              onPress={onBackToComputers}
              style={({ pressed }) => [
                styles.iconButton,
                {
                  backgroundColor: pressed ? colors.surfaceHover : colors.surfaceControl,
                  borderColor: colors.hairline,
                  borderRadius: radii.ticket,
                },
              ]}
            >
              <Text style={[styles.iconButtonText, { color: colors.ink }]}>←</Text>
            </Pressable>

            <Pressable
              testID="computer-switcher-button"
              accessibilityRole="button"
              accessibilityLabel={t.workspace.switchComputer}
              onPress={handleOpenSwitcher}
              style={({ pressed }) => [
                styles.switcherTrigger,
                {
                  backgroundColor: pressed ? colors.surfaceHover : colors.surfaceControl,
                  borderColor: colors.hairlineStrong,
                  borderRadius: radii.ticket,
                },
              ]}
            >
              <View
                style={[
                  styles.triggerDot,
                  { backgroundColor: activeHost?.online ? colors.green : colors.inkFaint },
                ]}
              />
              <Text numberOfLines={1} style={[styles.triggerLabel, { color: colors.ink }]}>
                {displayNameOf(activeHost)}
              </Text>
              <Text style={[styles.triggerChevron, { color: colors.ink500 }]}>▾</Text>
            </Pressable>

            <Pressable
              testID="workspace-reload-button"
              accessibilityRole="button"
              accessibilityLabel={t.workspace.reload}
              onPress={handleReload}
              style={({ pressed }) => [
                styles.iconButton,
                {
                  backgroundColor: pressed ? colors.surfaceHover : colors.surfaceControl,
                  borderColor: colors.hairline,
                  borderRadius: radii.ticket,
                },
              ]}
            >
              <Text style={[styles.iconButtonText, { color: colors.ink }]}>↻</Text>
            </Pressable>
          </View>
          )}

          {/* Android draws edge to edge, so softwareKeyboardLayoutMode "resize" no longer shrinks the window: pad the
              console by the keyboard so its page shrinks too and keeps its bottom (the terminal's key row, the
              composer) above the keyboard. iOS's WebView handles its keyboard itself. */}
          <KeyboardAvoidingView
            testID="workspace-keyboard-avoiding"
            behavior="padding"
            enabled={Platform.OS === 'android'}
            style={styles.webViewPool}
          >
            <View style={[styles.webViewPool, { backgroundColor: colors.surfaceCanvas }]}>
              {openedHosts.map((host) => {
                const isActive = host.id === activeHostId
                return (
                  <View
                    key={host.id}
                    style={[
                      StyleSheet.absoluteFill,
                      isActive ? styles.activePane : styles.inactivePane,
                    ]}
                    pointerEvents={isActive ? 'auto' : 'none'}
                  >
                    <HostWebView
                      ref={(instance) => {
                        if (instance) {
                          webViewRefs.current.set(host.id, instance)
                        } else {
                          webViewRefs.current.delete(host.id)
                        }
                      }}
                      userId={userId}
                      host={host}
                      relay={relay}
                      pairedStore={pairedStore}
                      relayOrigins={relayOrigins}
                      deviceName={deviceName}
                      targetNavigation={hostNavigations?.[host.id] ?? null}
                      onRequestSwitchHost={onSelectHostById}
                      onBackToComputers={onBackToComputers}
                      onHostsChanged={onRefreshHosts}
                      onPhoneBar={(bar) => setPhoneBar(host.id, bar)}
                      onOpenSettings={onOpenSettings}
                    />
                  </View>
                )
              })}
            </View>
          </KeyboardAvoidingView>
        </SafeAreaView>

        <Modal
          visible={visible && switcherOpen}
          transparent
          animationType="fade"
          onRequestClose={() => {
            setSwitcherOpen(false)
            setOfflineHint(null)
          }}
        >
          <Pressable
            style={[styles.modalBackdrop, { backgroundColor: colors.scrim }]}
            onPress={() => {
              setSwitcherOpen(false)
              setOfflineHint(null)
            }}
          >
            <Pressable
              style={[
                styles.sheet,
                {
                  backgroundColor: colors.surfaceElevated,
                  borderColor: colors.hairlineStrong,
                  borderRadius: radii.dialog,
                },
              ]}
              onPress={(event) => event.stopPropagation()}
            >
              <Text style={[styles.sheetTitle, { color: colors.ink500 }]}>
                {t.workspace.switcherTitle}
              </Text>

              {offlineHint && (
                <View
                  testID="switcher-offline-hint"
                  style={[
                    styles.hintBox,
                    {
                      backgroundColor: colors.tintYellow,
                      borderColor: colors.hairline,
                      borderRadius: radii.ticket,
                    },
                  ]}
                >
                  <Text style={[styles.hintText, { color: colors.ink700 }]}>{offlineHint}</Text>
                </View>
              )}

              <ScrollView style={styles.sheetList}>
                {hosts.map((host) => {
                  const isCurrent = host.id === activeHostId
                  const label = displayNameOf(host)
                  return (
                    <Pressable
                      key={host.id}
                      testID={`switcher-host-${host.id}`}
                      accessibilityRole="button"
                      onPress={() => handlePickComputer(host)}
                      style={({ pressed }) => [
                        styles.sheetRow,
                        {
                          backgroundColor: isCurrent
                            ? colors.surfaceActive
                            : pressed
                              ? colors.surfaceHover
                              : 'transparent',
                          borderRadius: radii.ticket,
                          opacity: host.online || isCurrent ? 1 : 0.72,
                        },
                      ]}
                    >
                      <View
                        style={[
                          styles.sheetDot,
                          { backgroundColor: host.online ? colors.green : colors.inkFaint },
                        ]}
                      />
                      <View style={styles.sheetMeta}>
                        <Text numberOfLines={1} style={[styles.sheetName, { color: colors.ink }]}>
                          {label}
                        </Text>
                        {!host.online && (
                          <Text numberOfLines={1} style={[styles.sheetSub, { color: colors.ink500 }]}>
                            {formatLastSeen(host.lastSeenAt, t)}
                          </Text>
                        )}
                      </View>
                      <Text
                        style={[
                          styles.sheetBadge,
                          {
                            color: isCurrent
                              ? colors.blue
                              : host.online
                                ? colors.greenText
                                : colors.ink500,
                          },
                        ]}
                      >
                        {isCurrent
                          ? t.workspace.currentBadge
                          : host.online
                            ? t.computers.online
                            : t.computers.offline}
                      </Text>
                    </Pressable>
                  )
                })}
              </ScrollView>

              <View style={[styles.sheetDivider, { backgroundColor: colors.hairline }]} />

              <View style={styles.sheetFooter}>
                <Pressable
                  testID="switcher-all-computers"
                  accessibilityRole="button"
                  onPress={() => {
                    setSwitcherOpen(false)
                    onBackToComputers()
                  }}
                  style={({ pressed }) => [
                    styles.footerButton,
                    {
                      backgroundColor: pressed ? colors.surfaceHover : 'transparent',
                      borderRadius: radii.ticket,
                    },
                  ]}
                >
                  <Text style={[styles.footerButtonText, { color: colors.ink }]}>
                    {t.workspace.allComputers}
                  </Text>
                </Pressable>
                <Pressable
                  testID="switcher-settings"
                  accessibilityRole="button"
                  onPress={() => {
                    setSwitcherOpen(false)
                    onOpenSettings()
                  }}
                  style={({ pressed }) => [
                    styles.footerButton,
                    {
                      backgroundColor: pressed ? colors.surfaceHover : 'transparent',
                      borderRadius: radii.ticket,
                    },
                  ]}
                >
                  <Text style={[styles.footerButtonText, { color: colors.ink }]}>
                    {t.workspace.settings}
                  </Text>
                </Pressable>
              </View>
            </Pressable>
          </Pressable>
        </Modal>
      </View>
    )
  },
)

const styles = StyleSheet.create({
  wrapper: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 10,
  },
  hiddenWrapper: {
    opacity: 0,
    zIndex: -1,
  },
  safe: {
    flex: 1,
  },
  header: {
    minHeight: 40,
    paddingHorizontal: 12,
    paddingTop: 4,
    paddingBottom: 2,
    borderBottomWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  iconButton: {
    width: 34,
    height: 34,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconButtonText: {
    fontSize: 16,
    fontWeight: '600',
  },
  switcherTrigger: {
    flex: 1,
    height: 34,
    borderWidth: 1,
    paddingHorizontal: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minWidth: 0,
  },
  triggerDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  triggerLabel: {
    flex: 1,
    fontSize: 14.5,
    fontWeight: '600',
  },
  triggerChevron: {
    fontSize: 13,
  },
  webViewPool: {
    flex: 1,
  },
  activePane: {
    zIndex: 2,
    opacity: 1,
  },
  inactivePane: {
    zIndex: 0,
    opacity: 0,
  },
  modalBackdrop: {
    flex: 1,
    justifyContent: 'flex-start',
    paddingTop: 64,
    paddingHorizontal: 16,
  },
  sheet: {
    borderWidth: 1,
    padding: 12,
    maxHeight: '72%',
  },
  sheetTitle: {
    fontSize: 12.5,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  hintBox: {
    marginVertical: 6,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  hintText: {
    fontSize: 13,
    lineHeight: 18,
  },
  sheetList: {
    marginTop: 4,
    maxHeight: 320,
  },
  sheetRow: {
    minHeight: 44,
    paddingHorizontal: 10,
    paddingVertical: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  sheetDot: {
    width: 9,
    height: 9,
    borderRadius: 4.5,
  },
  sheetMeta: {
    flex: 1,
    minWidth: 0,
  },
  sheetName: {
    fontSize: 15,
    fontWeight: '600',
  },
  sheetSub: {
    fontSize: 12,
    marginTop: 2,
  },
  sheetBadge: {
    fontSize: 12.5,
    fontWeight: '600',
  },
  sheetDivider: {
    height: StyleSheet.hairlineWidth,
    marginVertical: 8,
  },
  sheetFooter: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 8,
  },
  footerButton: {
    flex: 1,
    height: 38,
    alignItems: 'center',
    justifyContent: 'center',
  },
  footerButtonText: {
    fontSize: 14,
    fontWeight: '600',
  },
})
