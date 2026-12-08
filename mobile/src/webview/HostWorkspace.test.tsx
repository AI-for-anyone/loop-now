import { createRef } from 'react'
import { Keyboard, Linking, Platform, StyleSheet } from 'react-native'
import { act, fireEvent, render, waitFor } from '@testing-library/react-native'
import type { RelayClient } from '../relay/client'
import type { RelayHost } from '../relay/types'
import { createMemoryStorage, createPairedStore } from '../session/pairedStore'
import { HostWorkspace, type HostWorkspaceHandle } from './HostWorkspace'

interface MockWebViewProps {
  source?: { uri?: string }
  applicationNameForUserAgent?: string
  onShouldStartLoadWithRequest?: (req: { url: string; isTopFrame?: boolean }) => boolean
  onMessage?: (event: { nativeEvent: { data: string } }) => void
  onNavigationStateChange?: (nav: { url: string; canGoBack: boolean; loading: boolean }) => void
  onLoadStart?: () => void
  onLoadProgress?: (event: { nativeEvent: { progress: number } }) => void
  onLoadEnd?: () => void
}

const mockWebViewInstances: Array<{ props: MockWebViewProps; goBack: jest.Mock; reload: jest.Mock }> = []

jest.mock('react-native-webview', () => {
  const React = jest.requireActual('react') as typeof import('react')
  const { View } = jest.requireActual('react-native') as typeof import('react-native')
  const MockWebView = React.forwardRef(function MockWebView(
    props: MockWebViewProps,
    ref: React.Ref<unknown>,
  ) {
    const goBack = jest.fn()
    const reload = jest.fn()
    const entry = { props, goBack, reload }
    mockWebViewInstances.push(entry)
    React.useImperativeHandle(ref, () => ({ goBack, reload }))
    return React.createElement(View, { testID: `mock-webview-${props.source?.uri ?? 'none'}` })
  })
  return { __esModule: true, WebView: MockWebView, default: MockWebView }
})

const HOST_A: RelayHost = {
  id: 'host-a',
  name: 'Studio Mac',
  hostname: 'studio.loop-now.app',
  url: 'https://studio.loop-now.app',
  online: true,
  lastSeenAt: '2026-11-30T06:00:00.000Z',
}

const HOST_B: RelayHost = {
  id: 'host-b',
  name: 'Offline Mini',
  hostname: 'mini.loop-now.app',
  url: 'https://mini.loop-now.app',
  online: false,
  lastSeenAt: '2026-11-29T10:00:00.000Z',
}

describe('HostWorkspace', () => {
  beforeEach(() => {
    mockWebViewInstances.length = 0
    jest.restoreAllMocks()
  })

  it('opens a host via relay, re-pairs on 401 bridge message, enforces allowlist, and routes hardware back', async () => {
    const pairedStore = createPairedStore(createMemoryStorage())
    await pairedStore.markPaired('user_1', HOST_A.id, HOST_A.hostname)

    const relay: Pick<RelayClient, 'openHost'> = {
      openHost: jest.fn(async () => ({
        redirectTo: 'https://studio.loop-now.app/pair#fresh-code',
      })),
    }

    const openUrlSpy = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined)
    const onBackToComputers = jest.fn()
    const workspaceRef = createRef<HostWorkspaceHandle>()

    const { getByTestId } = await render(
      <HostWorkspace
        ref={workspaceRef}
        visible
        userId="user_1"
        hosts={[HOST_A, HOST_B]}
        openedHosts={[HOST_A]}
        activeHostId={HOST_A.id}
        relay={relay}
        pairedStore={pairedStore}
        relayOrigins={['https://relay.loop-now.app', 'https://loop-now.app']}
        deviceName="Pixel 9 · Loop Now app"
        onSelectHost={jest.fn()}
        onSelectHostById={jest.fn()}
        onBackToComputers={onBackToComputers}
        onOpenSettings={jest.fn()}
        onRefreshHosts={jest.fn()}
      />,
    )

    // Paired host opens directly without hitting relay.
    await waitFor(() => expect(getByTestId('mock-webview-https://studio.loop-now.app/')).toBeTruthy())
    expect(relay.openHost).not.toHaveBeenCalled()

    const initialInstance = mockWebViewInstances[mockWebViewInstances.length - 1]
    expect(initialInstance).toBeDefined()

    // URL allowlist blocks file:// and opens external links in the system browser.
    expect(initialInstance?.props.onShouldStartLoadWithRequest?.({ url: 'file:///etc/hosts' })).toBe(false)
    expect(openUrlSpy).not.toHaveBeenCalled()
    expect(initialInstance?.props.onShouldStartLoadWithRequest?.({ url: 'https://example.org/docs' })).toBe(false)
    expect(openUrlSpy).toHaveBeenCalledWith('https://example.org/docs')

    // iOS also asks about frames inside the page: they load in place and never open the browser.
    openUrlSpy.mockClear()
    const subframe = (url: string) =>
      initialInstance?.props.onShouldStartLoadWithRequest?.({ url, isTopFrame: false })
    expect(subframe('about:srcdoc')).toBe(true)
    expect(subframe('https://studio.loop-now.app/raw/preview')).toBe(true)
    expect(subframe('https://example.org/embed')).toBe(true)
    expect(subframe('file:///etc/hosts')).toBe(false)
    expect(subframe('javascript:alert(1)')).toBe(false)
    expect(openUrlSpy).not.toHaveBeenCalled()

    // Hardware back navigates WebView history first when canGoBack is true, then falls back to computers list.
    initialInstance?.props.onNavigationStateChange?.({
      url: 'https://studio.loop-now.app/p/demo/agents',
      canGoBack: true,
      loading: false,
    })
    expect(workspaceRef.current?.handleHardwareBack()).toBe(true)
    expect(initialInstance?.goBack).toHaveBeenCalledTimes(1)
    expect(onBackToComputers).not.toHaveBeenCalled()

    initialInstance?.props.onNavigationStateChange?.({
      url: 'https://studio.loop-now.app/',
      canGoBack: false,
      loading: false,
    })
    expect(workspaceRef.current?.handleHardwareBack()).toBe(true)
    expect(onBackToComputers).toHaveBeenCalledTimes(1)

    // Receiving an unauthenticated (401) bridge message triggers automatic re-pairing through the relay.
    await act(async () => {
      initialInstance?.props.onMessage?.({ nativeEvent: { data: '{"type":"unauthenticated"}' } })
    })
    await waitFor(() =>
      expect(getByTestId('mock-webview-https://studio.loop-now.app/pair#fresh-code')).toBeTruthy(),
    )
    expect(relay.openHost).toHaveBeenCalledTimes(1)

    // Switcher modal opens and shows offline hint when tapping an offline computer.
    await fireEvent.press(getByTestId('computer-switcher-button'))
    await fireEvent.press(getByTestId('switcher-host-host-b'))
    expect(getByTestId('switcher-offline-hint')).toBeTruthy()
  })

  it('reloads once on Android after pairing authenticates so WebView flushes the session cookie', async () => {
    const originalOs = Platform.OS
    Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true })
    try {
      const pairedStore = createPairedStore(createMemoryStorage())
      const relay: Pick<RelayClient, 'openHost'> = {
        openHost: jest.fn(async () => ({
          redirectTo: 'https://studio.loop-now.app/pair#one-time',
        })),
      }

      const { getByTestId } = await render(
        <HostWorkspace
          visible
          userId="user_1"
          hosts={[HOST_A]}
          openedHosts={[HOST_A]}
          activeHostId={HOST_A.id}
          relay={relay}
          pairedStore={pairedStore}
          relayOrigins={['https://relay.loop-now.app', 'https://loop-now.app']}
          deviceName="Pixel 9 · Loop Now app"
          onSelectHost={jest.fn()}
          onSelectHostById={jest.fn()}
          onBackToComputers={jest.fn()}
          onOpenSettings={jest.fn()}
          onRefreshHosts={jest.fn()}
        />,
      )

      await waitFor(() =>
        expect(getByTestId('mock-webview-https://studio.loop-now.app/pair#one-time')).toBeTruthy(),
      )
      const instance = mockWebViewInstances[mockWebViewInstances.length - 1]
      expect(instance?.reload).not.toHaveBeenCalled()

      await act(async () => {
        instance?.props.onMessage?.({ nativeEvent: { data: '{"type":"authenticated"}' } })
      })
      expect(instance?.reload).toHaveBeenCalledTimes(1)
      expect(await pairedStore.isPaired('user_1', HOST_A.id, HOST_A.hostname)).toBe(true)

      // Subsequent authenticated signals after the reload do not reload again.
      await act(async () => {
        instance?.props.onMessage?.({ nativeEvent: { data: '{"type":"authenticated"}' } })
      })
      expect(instance?.reload).toHaveBeenCalledTimes(1)

      // A later 401 re-pair also reloads once on Android after authenticating so the new cookie flushes.
      await act(async () => {
        instance?.props.onMessage?.({ nativeEvent: { data: '{"type":"unauthenticated"}' } })
      })
      await waitFor(() => expect(relay.openHost).toHaveBeenCalledTimes(2))
      const repairedInstance = mockWebViewInstances[mockWebViewInstances.length - 1]
      expect(repairedInstance).toBeDefined()
      expect(repairedInstance?.reload).not.toHaveBeenCalled()
      await act(async () => {
        repairedInstance?.props.onMessage?.({ nativeEvent: { data: '{"type":"authenticated"}' } })
      })
      expect(repairedInstance?.reload).toHaveBeenCalledTimes(1)
    } finally {
      Object.defineProperty(Platform, 'OS', { value: originalOs, configurable: true })
    }
  })

  it('drives the loading bar from onLoadProgress so Android SPA history updates never stick it on', async () => {
    const pairedStore = createPairedStore(createMemoryStorage())
    await pairedStore.markPaired('user_1', HOST_A.id, HOST_A.hostname)

    const relay: Pick<RelayClient, 'openHost'> = {
      openHost: jest.fn(),
    }

    const { getByTestId, queryByTestId } = await render(
      <HostWorkspace
        visible
        userId="user_1"
        hosts={[HOST_A]}
        openedHosts={[HOST_A]}
        activeHostId={HOST_A.id}
        relay={relay}
        pairedStore={pairedStore}
        relayOrigins={['https://relay.loop-now.app', 'https://loop-now.app']}
        deviceName="Pixel 9 · Loop Now app"
        onSelectHost={jest.fn()}
        onSelectHostById={jest.fn()}
        onBackToComputers={jest.fn()}
        onOpenSettings={jest.fn()}
        onRefreshHosts={jest.fn()}
      />,
    )

    await waitFor(() => expect(getByTestId('mock-webview-https://studio.loop-now.app/')).toBeTruthy())
    const instance = mockWebViewInstances[mockWebViewInstances.length - 1]
    expect(instance?.props.onLoadStart).toBeUndefined()
    expect(queryByTestId('webview-loading-bar')).toBeTruthy()

    await act(async () => {
      instance?.props.onLoadProgress?.({ nativeEvent: { progress: 0.45 } })
    })
    expect(queryByTestId('webview-loading-bar')).toBeTruthy()

    await act(async () => {
      instance?.props.onLoadProgress?.({ nativeEvent: { progress: 1 } })
    })
    expect(queryByTestId('webview-loading-bar')).toBeNull()

    // In-console SPA navigation updates history without firing load progress < 1.
    await act(async () => {
      instance?.props.onNavigationStateChange?.({
        url: 'https://studio.loop-now.app/settings',
        canGoBack: true,
        loading: false,
      })
    })
    expect(queryByTestId('webview-loading-bar')).toBeNull()

    // A real document reload shows the bar again and hides it once progress reaches 1.
    await act(async () => {
      instance?.props.onLoadProgress?.({ nativeEvent: { progress: 0.2 } })
    })
    expect(queryByTestId('webview-loading-bar')).toBeTruthy()
    await act(async () => {
      instance?.props.onLoadProgress?.({ nativeEvent: { progress: 1 } })
    })
    expect(queryByTestId('webview-loading-bar')).toBeNull()
  })

  it('deep-links an unpaired host through /v1/app/open, then lands on the target path after pairing authenticates, and navigates when already mounted', async () => {
    const pairedStore = createPairedStore(createMemoryStorage())
    const relay: Pick<RelayClient, 'openHost'> = {
      openHost: jest.fn(async () => ({
        redirectTo: 'https://studio.loop-now.app/pair#deep-code',
      })),
    }

    const baseProps = {
      visible: true,
      userId: 'user_1',
      hosts: [HOST_A],
      openedHosts: [HOST_A],
      activeHostId: HOST_A.id,
      relay,
      pairedStore,
      relayOrigins: ['https://relay.loop-now.app', 'https://loop-now.app'],
      deviceName: 'Pixel 9 · Loop Now app',
      onSelectHost: jest.fn(),
      onSelectHostById: jest.fn(),
      onBackToComputers: jest.fn(),
      onOpenSettings: jest.fn(),
      onRefreshHosts: jest.fn(),
    }

    const { getByTestId, rerender } = await render(
      <HostWorkspace
        {...baseProps}
        hostNavigations={{
          [HOST_A.id]: { path: '/p/loop-now/agents/a1/chat#run-77', seq: 1 },
        }}
      />,
    )

    // Unpaired host goes through /pair first.
    await waitFor(() =>
      expect(getByTestId('mock-webview-https://studio.loop-now.app/pair#deep-code')).toBeTruthy(),
    )
    expect(relay.openHost).toHaveBeenCalledTimes(1)

    // Once pairing authenticates, the WebView navigates directly to the deep-linked path.
    const pairInstance = mockWebViewInstances[mockWebViewInstances.length - 1]
    await act(async () => {
      pairInstance?.props.onMessage?.({ nativeEvent: { data: '{"type":"authenticated"}' } })
    })
    await waitFor(() =>
      expect(
        getByTestId('mock-webview-https://studio.loop-now.app/p/loop-now/agents/a1/chat#run-77'),
      ).toBeTruthy(),
    )

    // A later notification tap for the same already-mounted host navigates directly to the new path.
    await rerender(
      <HostWorkspace
        {...baseProps}
        hostNavigations={{
          [HOST_A.id]: { path: '/p/loop-now/tasks/t9?record=n4', seq: 2 },
        }}
      />,
    )
    await waitFor(() =>
      expect(
        getByTestId('mock-webview-https://studio.loop-now.app/p/loop-now/tasks/t9?record=n4'),
      ).toBeTruthy(),
    )
  })

  it('keeps the deep-linked path of an unpaired host when the page reports "/" before pairing authenticates on Android', async () => {
    const originalOs = Platform.OS
    Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true })
    try {
      const pairedStore = createPairedStore(createMemoryStorage())
      const relay: Pick<RelayClient, 'openHost'> = {
        openHost: jest.fn(async () => ({
          redirectTo: 'https://studio.loop-now.app/pair#deep-code',
        })),
      }

      const { getByTestId } = await render(
        <HostWorkspace
          visible
          userId="user_1"
          hosts={[HOST_A]}
          openedHosts={[HOST_A]}
          activeHostId={HOST_A.id}
          relay={relay}
          pairedStore={pairedStore}
          relayOrigins={['https://relay.loop-now.app', 'https://loop-now.app']}
          deviceName="Pixel 9 · Loop Now app"
          hostNavigations={{
            [HOST_A.id]: { path: '/p/loop-now/tasks/t9?record=n4', seq: 1 },
          }}
          onSelectHost={jest.fn()}
          onSelectHostById={jest.fn()}
          onBackToComputers={jest.fn()}
          onOpenSettings={jest.fn()}
          onRefreshHosts={jest.fn()}
        />,
      )

      await waitFor(() =>
        expect(getByTestId('mock-webview-https://studio.loop-now.app/pair#deep-code')).toBeTruthy(),
      )
      const pairInstance = mockWebViewInstances[mockWebViewInstances.length - 1]

      // The pair page redeems the code and routes client-side to "/": the navigation change
      // arrives before the bridge reports the session as authenticated.
      await act(async () => {
        pairInstance?.props.onNavigationStateChange?.({
          url: 'https://studio.loop-now.app/',
          canGoBack: true,
          loading: false,
        })
      })
      await act(async () => {
        pairInstance?.props.onMessage?.({ nativeEvent: { data: '{"type":"authenticated"}' } })
      })

      // The WebView loads the event's place (a new document also flushes the cookie on Android)
      // instead of reloading "/".
      await waitFor(() =>
        expect(
          getByTestId('mock-webview-https://studio.loop-now.app/p/loop-now/tasks/t9?record=n4'),
        ).toBeTruthy(),
      )
      expect(pairInstance?.reload).not.toHaveBeenCalled()
      expect(await pairedStore.isPaired('user_1', HOST_A.id, HOST_A.hostname)).toBe(true)

      // The page at the target path authenticating again does not navigate or reload again.
      const targetInstance = mockWebViewInstances[mockWebViewInstances.length - 1]
      const instancesBefore = mockWebViewInstances.length
      await act(async () => {
        targetInstance?.props.onMessage?.({ nativeEvent: { data: '{"type":"authenticated"}' } })
      })
      expect(targetInstance?.reload).not.toHaveBeenCalled()
      expect(getByTestId('mock-webview-https://studio.loop-now.app/p/loop-now/tasks/t9?record=n4')).toBeTruthy()
      expect(
        mockWebViewInstances
          .slice(instancesBefore)
          .every((entry) => entry.props.source?.uri === targetInstance?.props.source?.uri),
      ).toBe(true)
    } finally {
      Object.defineProperty(Platform, 'OS', { value: originalOs, configurable: true })
    }
  })

  it('marks the WebView user agent with LoopNowApp/<version> and keeps only back, switcher and reload in a borderless app bar (no gear)', async () => {
    const pairedStore = createPairedStore(createMemoryStorage())
    await pairedStore.markPaired('user_1', HOST_A.id, HOST_A.hostname)

    const relay: RelayClient = {
      baseUrl: 'https://relay.loop-now.app',
      listHosts: jest.fn(async () => [HOST_A]),
      openHost: jest.fn(),
      registerPushToken: jest.fn(),
      unregisterPushToken: jest.fn(),
      deleteAccount: jest.fn(),
    }

    const { getByTestId, queryByTestId } = await render(
      <HostWorkspace
        visible
        userId="user_1"
        hosts={[HOST_A]}
        openedHosts={[HOST_A]}
        activeHostId={HOST_A.id}
        relay={relay}
        pairedStore={pairedStore}
        relayOrigins={['https://relay.loop-now.app', 'https://loop-now.app']}
        deviceName="Pixel 9 · Loop Now app"
        onSelectHost={jest.fn()}
        onSelectHostById={jest.fn()}
        onBackToComputers={jest.fn()}
        onOpenSettings={jest.fn()}
        onRefreshHosts={jest.fn()}
      />,
    )

    await waitFor(() => expect(getByTestId('mock-webview-https://studio.loop-now.app/')).toBeTruthy())
    const instance = mockWebViewInstances[mockWebViewInstances.length - 1]
    expect(instance?.props.applicationNameForUserAgent).toMatch(/^LoopNowApp\/[^\s]+$/)

    // App bar keeps back, computer switcher and reload; the app settings gear is omitted so only the console gear remains.
    expect(getByTestId('workspace-back-button')).toBeTruthy()
    expect(getByTestId('computer-switcher-button')).toBeTruthy()
    expect(getByTestId('workspace-reload-button')).toBeTruthy()
    expect(queryByTestId('workspace-settings-button')).toBeNull()

    // App bar drops its bottom hairline so it reads seamlessly as one bar with the embedded console header below.
    const header = getByTestId('workspace-header')
    const flattened = Array.isArray(header.props.style)
      ? Object.assign({}, ...header.props.style)
      : header.props.style
    expect(flattened.borderBottomWidth).toBe(0)
  })

  it("steps its header aside when the console draws its own phone bar, and takes the console's app actions", async () => {
    const pairedStore = createPairedStore(createMemoryStorage())
    await pairedStore.markPaired('user_1', HOST_A.id, HOST_A.hostname)
    const relay: Pick<RelayClient, 'openHost'> = { openHost: jest.fn() }
    const onBackToComputers = jest.fn()
    const onOpenSettings = jest.fn()
    const { getByTestId, queryByTestId } = await render(
      <HostWorkspace
        visible
        userId="user_1"
        hosts={[HOST_A]}
        openedHosts={[HOST_A]}
        activeHostId={HOST_A.id}
        relay={relay}
        pairedStore={pairedStore}
        relayOrigins={['https://relay.loop-now.app', 'https://loop-now.app']}
        deviceName="Pixel 9 · Loop Now app"
        onSelectHost={jest.fn()}
        onSelectHostById={jest.fn()}
        onBackToComputers={onBackToComputers}
        onOpenSettings={onOpenSettings}
        onRefreshHosts={jest.fn()}
      />,
    )
    await waitFor(() => expect(getByTestId('mock-webview-https://studio.loop-now.app/')).toBeTruthy())
    const instance = () => mockWebViewInstances[mockWebViewInstances.length - 1]
    const post = async (payload: unknown) => {
      await act(async () => {
        instance()?.props.onMessage?.({ nativeEvent: { data: JSON.stringify(payload) } })
      })
    }

    // An older console says nothing: the app keeps its own header.
    expect(getByTestId('workspace-header')).toBeTruthy()

    // The console draws its own bar: one bar on screen, the status bar area in the bar's colour.
    await post({ type: 'phone-bar', shown: true, background: 'rgb(250, 250, 250)' })
    await waitFor(() => expect(queryByTestId('workspace-header')).toBeNull())

    // The console's computer sheet offers the app's actions.
    await post({ type: 'open-settings' })
    expect(onOpenSettings).toHaveBeenCalledTimes(1)
    await post({ type: 'show-computers' })
    expect(onBackToComputers).toHaveBeenCalledTimes(1)
    // The mock WebView makes a new handle each render: count reloads across all of them.
    const reloads = () => mockWebViewInstances.reduce((sum, entry) => sum + entry.reload.mock.calls.length, 0)
    const before = reloads()
    await post({ type: 'reload' })
    expect(reloads()).toBe(before + 1)
    // Reloading forgets the bar until the console says again.
    await waitFor(() => expect(getByTestId('workspace-header')).toBeTruthy())

    // Turned wide (no phone bar): the header comes back.
    await post({ type: 'phone-bar', shown: true, background: null })
    await waitFor(() => expect(queryByTestId('workspace-header')).toBeNull())
    await post({ type: 'phone-bar', shown: false, background: null })
    await waitFor(() => expect(getByTestId('workspace-header')).toBeTruthy())
  })

  it.each([
    ['android', 300],
    ['ios', 0],
  ])('on %s keeps the console above the software keyboard by %d px (Android edge-to-edge does not resize the window)', async (os, expected) => {
    const originalOs = Platform.OS
    Object.defineProperty(Platform, 'OS', { value: os, configurable: true })
    const listeners = new Map<string, (event: unknown) => void>()
    const addListenerSpy = jest.spyOn(Keyboard, 'addListener').mockImplementation((eventName, callback) => {
      listeners.set(eventName, callback as (event: unknown) => void)
      return { remove: jest.fn() } as unknown as ReturnType<typeof Keyboard.addListener>
    })
    try {
      const relay: Pick<RelayClient, 'openHost'> = {
        openHost: jest.fn(async () => ({ redirectTo: 'https://studio.loop-now.app/pair#one-time' })),
      }
      const { getByTestId } = await render(
        <HostWorkspace
          visible
          userId="user_1"
          hosts={[HOST_A]}
          openedHosts={[HOST_A]}
          activeHostId={HOST_A.id}
          relay={relay}
          pairedStore={createPairedStore(createMemoryStorage())}
          relayOrigins={['https://relay.loop-now.app', 'https://loop-now.app']}
          deviceName="Pixel 9 · Loop Now app"
          onSelectHost={jest.fn()}
          onSelectHostById={jest.fn()}
          onBackToComputers={jest.fn()}
          onOpenSettings={jest.fn()}
          onRefreshHosts={jest.fn()}
        />,
      )
      // The console area below the app bar, as laid out on a 1080×2400 (412×915 dp) screen.
      await fireEvent(getByTestId('workspace-keyboard-avoiding'), 'layout', {
        persist: jest.fn(),
        nativeEvent: { layout: { x: 0, y: 88, width: 412, height: 803 } },
      })
      await act(async () => {
        listeners.get('keyboardDidShow')?.({
          duration: 0,
          easing: 'keyboard',
          endCoordinates: { screenX: 0, screenY: 591, width: 412, height: 324 },
        })
      })
      await waitFor(() => {
        const flat = StyleSheet.flatten(getByTestId('workspace-keyboard-avoiding').props.style)
        expect(flat.paddingBottom ?? 0).toBe(expected)
      })
    } finally {
      addListenerSpy.mockRestore()
      Object.defineProperty(Platform, 'OS', { value: originalOs, configurable: true })
    }
  })
})
