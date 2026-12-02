# Publishing the extension in the Chrome Web Store

中文：[README.zh-CN.md](README.zh-CN.md)

Everything the Chrome Web Store dashboard asks for. The person uploads and submits by hand in the dashboard
(https://chrome.google.com/webstore/devconsole), with their own Google account; nothing here signs in for them.

## The package

```sh
cd extension
npm ci && npm run build
npm run pack -- --version 0.3.0   # checks the manifest says 0.3.0, writes release/loop-now-chrome-0.3.0.zip
```

The zip is `dist/` without what only a development copy has: the manifest's `key` and `loop-now.json`. A new version
needs a higher `version` in `extension/package.json` (the build copies it into the manifest); the store refuses a
version it already has.

## The item id

The store gives the item its id on the first upload (a draft is enough; it does not have to be published). The id of
an unpacked build (`fnfgpeofacpkiafajjiphfgmhfemeaie`) comes from the public key in `static/manifest.json` and is not
the store's. After the first upload:

1. Copy the item id from the dashboard into `StoreExtensionID` in `internal/browserhost/browserhost.go`. Loop Now's
   native messaging helper then lets the store extension in (`allowed_origins`), and Settings › Browser links to the
   listing.
2. Release Loop Now with that change, so the desktop app registers the helper with the store id.

Until then, the store extension connects only with a pairing code.

## Store listing

Texts: [listing.en.md](listing.en.md) (default language) and [listing.zh_CN.md](listing.zh_CN.md). Screenshots and the
promo tile are in `screenshots/`, the store icon is `icon-128.png`; how they are made: [screenshots/README.md](screenshots/README.md).

## Privacy practices tab

**Single purpose**

> Lets the AI Agents a person runs in Loop Now, an app on the same computer, use this Chrome: open, read and act on web
> pages in a "Loop Now" tab group. Loop Now asks the person before an Agent opens a site, clicks or types, unless they
> allowed that Agent on the site or gave it full access.

**Permission justifications**

| Permission | Why |
| --- | --- |
| `tabGroups` | Keeps every tab an Agent opens in one "Loop Now" tab group, so the person sees which tabs Agents use, and takes a tab out of the group when the person takes it back. |
| `scripting` | Runs the extension's own script in a tab of the "Loop Now" group to read the page for the Agent (text, an outline of the elements, finding text, scrolling). |
| `debugger` | Clicks, types and presses keys in a tab of the "Loop Now" group with trusted input events, when an Agent acts (Loop Now asks the person first unless they allowed that Agent on the site or gave it full access). It attaches only while the Agent acts and detaches about 10 seconds after. |
| `storage` | Keeps the local Loop Now's address and connection key (local storage) and the list of Agent tabs (session storage). |
| `alarms` | Wakes the extension every 30 seconds to reconnect to Loop Now when Loop Now restarts. |
| `nativeMessaging` | Asks Loop Now's helper on the same computer (`app.loop_now.browser`) for Loop Now's local address and key, so the extension connects without any setup. |
| Host permission `<all_urls>` | Agents work on the sites the person asks them to, which can be any site: reading a page, taking a screenshot and knowing a tab's address and title need access to it. It also connects to Loop Now at `http://127.0.0.1`. |

**Remote code:** No. All of the extension's code is in the package.

**Data usage.** The extension sends nothing off the computer: it talks only to Loop Now at `127.0.0.1` on the same
computer, which the person installed and runs. Answers:

- Data collected: none of the categories. (The extension passes the address, title, text and screenshots of the tabs in
  the "Loop Now" group to the Loop Now app on the same computer, for the person's own Agents; it is not collected by the
  developer or anyone else. Should the review ask for it anyway, tick *Website content* and *Web history* and say they
  are used only for the single purpose and never leave the computer.)
- I do not sell or transfer user data to third parties, outside of the approved use cases: certified.
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose: certified.
- I do not use or transfer user data to determine creditworthiness or for lending purposes: certified.
- Privacy policy URL: https://ai-for-anyone.github.io/loop-now/privacy (https://loop-now.app/privacy once the website
  moves there).

## Distribution

Public, all regions. Free.

## Review notes (optional field "Notes for the reviewer")

> The extension needs the Loop Now app (open source, https://github.com/AI-for-anyone/loop-now) running on the same
> computer; without it the popup says "Not set up". To try it: install Loop Now, open Settings › Browser, click
> "Get a code", then enter the address and code in the extension's popup. An Agent in Loop Now with "Can use Chrome" on
> can then open pages in the "Loop Now" tab group; in its default (supervised) mode every action that opens a site, clicks
> or types asks in Loop Now first.
