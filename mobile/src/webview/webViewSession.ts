import { requireOptionalNativeModule } from 'expo-modules-core'

export interface NativeWebViewSessionModule {
  clearAllAsync(): Promise<void>
}

export const WEBVIEW_SESSION_MODULE_NAME = 'LoopNowWebViewSession'

// Clears native WebView cookies (including HttpOnly device-session cookies) and website storage.
// Invokes our local Expo module on Android (CookieManager.removeAllCookies + flush + WebStorage)
// and iOS (WKWebsiteDataStore.removeData + the Loop Now cookies in the shared HTTPCookieStorage).
export async function clearWebViewSessionData(): Promise<void> {
  const nativeModule = requireOptionalNativeModule<NativeWebViewSessionModule>(
    WEBVIEW_SESSION_MODULE_NAME,
  )
  if (!nativeModule || typeof nativeModule.clearAllAsync !== 'function') {
    return
  }
  await nativeModule.clearAllAsync()
}
