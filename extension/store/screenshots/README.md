# How the store screenshots are made

The images here are 1280 × 800 (screenshots) and 440 × 280 (small promo tile), English (`.en`) and Chinese (`.zh`).
They are composed by `source/compose.html` in a headless Chrome from captures of a real Loop Now:

1. A trial Loop Now built from this branch (own port and data folder, `LOOP_NOW_BROWSER_NATIVE_HOST` pointing at a test
   Chrome profile's `NativeMessagingHosts`), and that Chrome (headless, `--mute-audio --use-mock-keychain
   --password-store=basic`) with the store zip loaded, which connects by native messaging.
2. Two supervised Claude Code Agents with "Can use Chrome", asked (in English and in Chinese) to open the repository on
   GitHub and click Issues; the chat with the pending approval card (`raw/chat.<lang>.png`) and Settings › Browser
   (`raw/settings-tall.<lang>.png`) are captured at 1280 × 800 (2× pixels) with `?lang=en-US|zh-CN`. The computer's
   name in the sidebar is replaced with "My MacBook Pro" before each capture.
3. The popup is `popup.html` of the build with `source/popup-shim.js` standing in for the extension APIs (fixture tabs),
   served over HTTP and captured at 340 px wide (`raw/popup-connected.<lang>.png`); the GitHub page
   (`raw/github.png`) is captured with the committer's name replaced.
4. `compose.html?shot=approval|tabgroup|popup|settings|promo&lang=en|zh`, served over HTTP from `extension/` with the
   captures in `store/screenshots/raw/` (it also loads the toolbar icon from `icon-source/`), is captured at the image's
   size. The tab strip of the Chrome window is drawn; Chrome's own window frame cannot be captured headless.

The extension's icons are Loop Now's app icon (`desktop/build/icon.icon`): `../../icon-source/icon.svg` for 48 and
128 px, and `../../icon-source/icon-small.svg` for 16 and 32 px (Chrome's toolbar; the loop and the dot larger, on whole
pixels, no shadow), each rendered by headless Chrome at its size with a transparent background. The store icon
`../icon-128.png` is the desktop app's own rendering (the 1024 px image of `desktop/build/icon.icns`, cropped to what
is not transparent) at 96 × 96, centred on a transparent 128 × 128.
