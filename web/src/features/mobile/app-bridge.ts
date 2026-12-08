import { inMobileApp } from './mobile-app'

// Messages the console sends the Loop Now phone app it runs in (mobile/src/webview/bridge.ts reads them):
// - phone-bar: whether the console shows its own phone top bar, and its background, so the app hides its own header and
//   colours the status bar area to match;
// - show-computers / reload / open-settings: the app's own actions, offered in the console's computer sheet.
export type AppBridgeMessage =
  | { type: 'phone-bar'; shown: boolean; background: string | null }
  | { type: 'show-computers' }
  | { type: 'reload' }
  | { type: 'open-settings' }

interface AppWindow {
  ReactNativeWebView?: { postMessage: (message: string) => void }
  // Set by the app's injected bridge when it understands the actions above (older apps don't).
  __loopNowAppActions?: number
}

const appWindow = () => (typeof window === 'undefined' ? undefined : (window as unknown as AppWindow))

export function postToApp(message: AppBridgeMessage): boolean {
  const target = appWindow()?.ReactNativeWebView
  if (!inMobileApp() || typeof target?.postMessage !== 'function') return false
  try {
    target.postMessage(JSON.stringify(message))
    return true
  } catch {
    return false
  }
}

// Whether the app this console runs in takes the show-computers / reload / open-settings actions.
export function appActionsAvailable(): boolean {
  return inMobileApp() && typeof appWindow()?.ReactNativeWebView?.postMessage === 'function' && (appWindow()?.__loopNowAppActions ?? 0) >= 1
}
