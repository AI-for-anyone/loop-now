---
title: Connect your coding agents to Chrome
description: Install the Loop Now Chrome extension, connect it to your local app, and choose which agents may use browser tabs and upload files.
---

# Agents in your Chrome

With **Can use Chrome** on, an Agent opens pages, reads them, clicks, types, uploads files and takes screenshots in your
own Chrome, where you are signed in to your sites, without taking your screen: the tab you look at stays in front, and an
upload button opens no file window. It works through Loop Now's Chrome extension, which talks only to the Loop Now on this
computer. Agents of every runtime can use it: Claude Code, Codex, Antigravity, Grok, Pi and local ACP commands.

## Install the extension (once)

1. Install **Loop Now** from the Chrome Web Store; **Global settings › Browser** links to it. (Until the listing is out,
   load the development copy, below.)
2. It connects by itself when Loop Now told Chrome where it is. The desktop app does that every time it starts: it puts a
   small helper in its data folder and registers it with Chrome (and Chrome Beta, Dev or Canary, Chromium, Edge and Brave
   when you have them) through Chrome's native messaging; the helper only answers the extension with this Loop Now's
   address and key. A server running on its own does it once you run `loop-server browser-host install` with the
   server's environment (`loop-server browser-host uninstall` takes it away again).
3. Otherwise, connect it with a code: in Settings › Browser click **Get a code**, then click the Loop Now button in
   Chrome's toolbar and enter the address and the code there. A code works once, for 10 minutes.

The Loop Now button then says **Connected to Loop Now on this computer**, and Settings › Browser shows how it connected.
One Chrome profile connects to one Loop Now: with several (desktop profiles, a server of its own), the helper answers for
the one that registered it last, and a pairing you made wins over the helper until you click **Forget** in the popup.

Then turn on **Can use Chrome** in an Agent's settings (Prompt & Workspace).

### For development

Loop Now also keeps a copy of the extension in its data folder, shown under **For development** in Settings › Browser:

1. In Chrome, open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose that folder (or drag the folder onto the page). On a Mac, **Show in Finder** opens it
   for you.

The folder holds the address and a key of this Loop Now, so this copy always connects to it; when Loop Now updates the
extension, the folder is refreshed and the extension reloads itself.

## What Agents can do, and what they cannot

- Every Agent tab sits in one Chrome tab group, **Loop Now**. A tab belongs to the Agent conversation or task step that
  opened it; an Agent can use only its own tabs, never the tabs you opened, and never another Agent's.
- The tools: list its tabs, open a page, go to another address, read the page (an outline with element references), get
  the page text, find text, screenshot, click, type, press keys, upload files (`upload_file`), scroll, wait, close a tab.
  Only `http` and `https` pages.
- A click that makes a page ask for a file (an upload button) opens no file window over your Chrome; the Agent is told
  to use `upload_file`, which puts files of this computer straight into the page's upload field. A page's own file picker
  (`showOpenFilePicker` and the like) is answered as if you cancelled it.
- What can still show a window after an Agent's action: Chrome's Save dialog for a download, when Chrome is set to ask
  where to save each file (Chrome › Settings › Downloads); what a site asks of your computer, such as camera, microphone
  or location access, or a passkey; and a popup window an Agent's page opens while Chrome is not the app in front, which
  can bring Chrome forward (its tab then joins the Agent's group).
- The tab you look at stays in front: an Agent works in its tabs behind yours, screenshots included. A tab its page opens
  (a link to a new tab) joins its group behind your tab, and so does the tab of a popup window it opens (a popup that
  cannot join is minimized).
- Loop Now never opens a Chrome window itself (on a Mac a new window would come over what you are doing and take your
  keyboard). With no Chrome window open, an Agent asks you to open one (Cmd+N in Chrome), then goes on.
- A task step's tabs close when the task ends; an Agent's chat keeps its tabs until it or you close them.

## When Loop Now asks you

Reading never asks: listing tabs, reading a page, finding text, scrolling, screenshots, waiting. Opening a page, going to
another site, clicking, typing, pressing keys, uploading files and closing a tab are asked about first, with a card in the
conversation
(and in the Inbox): **Allow**, **Allow on this site** or **Reject**. **Allow on this site** lets that Agent act on that site
without asking again, in its chat and its task steps; the sites are listed in Settings › Browser, where you can revoke
them. In **Full access** nothing is asked. An upload's card names each file with its size, its full path, and the site it
goes to.

Loop Now asks once per action, whatever the CLI's own permission settings say.

## Stop everything

**Stop all**, in Settings › Browser or in the extension's popup, closes every Agent tab and stops browser actions in
progress. You can also close one tab there, or close the tab group in Chrome.

## Good to know

- While an Agent clicks, types, presses keys or uploads, and when it takes a screenshot of a tab that is not the one you
  look at, Chrome shows "Loop Now started debugging this browser" at the top; it goes away about 15 seconds after the
  last such action. Reading never shows it, nor a screenshot of the tab you have in front.
- Uploading needs Chrome to let the extension read files: the copy loaded from Loop Now's folder may; one from the
  Chrome Web Store needs **Allow access to file URLs** turned on (`chrome://extensions` › Loop Now › Details). An Agent
  that cannot upload says so.
- Uploading needs the extension 0.3.3 or later. After Loop Now updates, Chrome may keep running the older one: click the
  reload button on Loop Now in `chrome://extensions`.
- Nothing goes through the internet: the extension connects to `127.0.0.1` only (see [Privacy](../privacy.md)).
  Settings › Browser is also reachable through Remote access, like the rest of the console; pairing codes are made only
  on the computer itself.
- Claude Code Agents used Anthropic's Claude in Chrome extension before; they now use Loop Now's extension instead, and
  their switch stays on.
