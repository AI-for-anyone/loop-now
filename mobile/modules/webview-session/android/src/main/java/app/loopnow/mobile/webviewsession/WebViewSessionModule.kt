package app.loopnow.mobile.webviewsession

import android.os.Handler
import android.os.Looper
import android.webkit.CookieManager
import android.webkit.WebStorage
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// Native Expo module that clears WebView cookies (including HttpOnly device-session cookies)
// and origin storage on sign-out, flushing Android's CookieManager so the cleared Cookies DB
// survives an immediate app force-stop.
class WebViewSessionModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("LoopNowWebViewSession")

    AsyncFunction("clearAllAsync") { promise: Promise ->
      val mainHandler = Handler(Looper.getMainLooper())
      mainHandler.post {
        try {
          WebStorage.getInstance().deleteAllData()
          val cookieManager = CookieManager.getInstance()
          cookieManager.removeAllCookies {
            try {
              cookieManager.flush()
              // CookieManager.flush() dispatches the SQLite write onto Chromium's DB thread.
              // Yield briefly and flush once more so a fast sign-out + force-stop sees an empty Cookies DB.
              mainHandler.postDelayed({
                try {
                  cookieManager.flush()
                  promise.resolve(null)
                } catch (e: Throwable) {
                  promise.reject("ERR_WEBVIEW_COOKIE_FLUSH", e.message ?: "Failed to flush WebView cookies", e)
                }
              }, 150L)
            } catch (e: Throwable) {
              promise.reject("ERR_WEBVIEW_COOKIE_FLUSH", e.message ?: "Failed to flush WebView cookies", e)
            }
          }
        } catch (e: Throwable) {
          promise.reject("ERR_WEBVIEW_COOKIE_CLEAR", e.message ?: "Failed to clear WebView cookies", e)
        }
      }
    }
  }
}
