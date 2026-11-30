import ExpoModulesCore
import WebKit

public class WebViewSessionModule: Module {
  public func definition() -> ModuleDefinition {
    Name("LoopNowWebViewSession")

    AsyncFunction("clearAllAsync") { (promise: Promise) in
      DispatchQueue.main.async {
        let dataStore = WKWebsiteDataStore.default()
        let types = WKWebsiteDataStore.allWebsiteDataTypes()
        dataStore.removeData(ofTypes: types, modifiedSince: .distantPast) {
          promise.resolve(nil)
        }
      }
    }
  }
}
