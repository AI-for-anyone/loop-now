# Agents in your Chrome

With **Can use Chrome** on, an Agent opens pages, reads them, clicks, types and takes screenshots in your own Chrome, where
you are signed in to your sites. It works through Loop Now's Chrome extension, which talks only to the Loop Now on this
computer. For now Claude Code and Codex Agents can use it.

## Install the extension (once)

Loop Now keeps the extension in a folder of its own and shows it in **Global settings › Browser**.

1. In Chrome, open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the folder Settings › Browser shows (or drag the folder onto the page). On a Mac,
   **Show in Finder** opens it for you.

The LN button in Chrome's toolbar then says **Connected to Loop Now on this computer**. The folder holds the address and a
key of this Loop Now, so the extension connects to it without any setup; when Loop Now updates the extension, the folder
is refreshed and the extension reloads itself. One Chrome profile connects to one Loop Now.

Then turn on **Can use Chrome** in an Agent's settings (Prompt & Workspace).

## What Agents can do, and what they cannot

- Every Agent tab sits in one Chrome tab group, **Loop Now**. A tab belongs to the Agent conversation or task step that
  opened it; an Agent can use only its own tabs, never the tabs you opened, and never another Agent's.
- The tools: list its tabs, open a page, go to another address, read the page (an outline with element references), get
  the page text, find text, screenshot, click, type, press keys, scroll, wait, close a tab. Only `http` and `https` pages.
- A task step's tabs close when the task ends; an Agent's chat keeps its tabs until it or you close them.

## When Loop Now asks you

Reading never asks: listing tabs, reading a page, finding text, scrolling, screenshots, waiting. Opening a page, going to
another site, clicking, typing, pressing keys and closing a tab are asked about first, with a card in the conversation
(and in the Inbox): **Allow**, **Allow on this site** or **Reject**. **Allow on this site** lets that Agent act on that site
without asking again, in its chat and its task steps; the sites are listed in Settings › Browser, where you can revoke
them. In **Full access** nothing is asked.

Loop Now asks once per action, whatever the CLI's own permission settings say.

## Stop everything

**Stop all**, in Settings › Browser or in the extension's popup, closes every Agent tab and stops browser actions in
progress. You can also close one tab there, or close the tab group in Chrome.

## Good to know

- While an Agent clicks, types or presses keys, Chrome shows "Loop Now started debugging this browser" at the top; it
  goes away about 15 seconds after the last such action. Reading never shows it.
- A screenshot brings its tab to the front of its window.
- Nothing goes through the internet: the extension connects to `127.0.0.1` only. Settings › Browser is also reachable
  through Remote access, like the rest of the console.
- Claude Code Agents used Anthropic's Claude in Chrome extension before; they now use Loop Now's extension instead, and
  their switch stays on.
