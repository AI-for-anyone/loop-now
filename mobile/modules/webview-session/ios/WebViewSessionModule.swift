import ExpoModulesCore
import WebKit

// Native Expo module that clears the WebView session on sign-out: all WKWebView website data
// (cookies, including HttpOnly device-session cookies, and storage), and the Loop Now cookies in the
// app's shared HTTPCookieStorage. react-native-webview with sharedCookiesEnabled copies WebView
// cookies into that storage and back into every new WebView, so a cookie left there would bring the
// computer's device session back after sign-out.
public class WebViewSessionModule: Module {
  public func definition() -> ModuleDefinition {
    Name("LoopNowWebViewSession")

    AsyncFunction("clearAllAsync") { (promise: Promise) in
      DispatchQueue.main.async {
        WebViewSessionModule.deleteLoopNowCookies()
        let dataStore = WKWebsiteDataStore.default()
        let types = WKWebsiteDataStore.allWebsiteDataTypes()
        dataStore.removeData(ofTypes: types, modifiedSince: .distantPast) {
          // A WebView still alive during the removal may have copied a cookie back meanwhile.
          WebViewSessionModule.deleteLoopNowCookies()
          promise.resolve(nil)
        }
      }
    }
  }

  // Only the computers' and relay's cookies: other cookies of the app (the sign-in service's) are
  // not the WebView's to clear.
  static func deleteLoopNowCookies() {
    let storage = HTTPCookieStorage.shared
    for cookie in storage.cookies ?? [] where isLoopNowDomain(cookie.domain) {
      storage.deleteCookie(cookie)
    }
  }

  static func isLoopNowDomain(_ domain: String) -> Bool {
    var host = domain.lowercased()
    if host.hasPrefix(".") {
      host.removeFirst()
    }
    return host == "loop-now.app" || host.hasSuffix(".loop-now.app")
  }
}
