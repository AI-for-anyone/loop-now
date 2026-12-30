---
title: Privacy in the Loop Now extension and website
titleTemplate: false
description: Find out what the Chrome extension handles and stores, how it connects to Loop Now and what the website measures.
---

# Privacy

_Last updated: December 8, 2026_

This page covers **Loop Now's Chrome extension** (“Loop Now” in the Chrome Web Store) and, at the end,
[this website](#this-website). Loop Now is source-available software that runs on your own computer; the extension lets the
Agents you run in Loop Now use your Chrome.

## In short

- The extension talks **only to Loop Now on the same computer** (`127.0.0.1` or `localhost`). It sends nothing to us or
  to anyone else.
- It has **no analytics, no ads and no tracking**, and nobody sells or shares what passes through it.
- It reads and acts only on the tabs in its **“Loop Now”** tab group: the ones your Agents open, and a tab you hand
  over yourself from its popup. It does not read your other tabs.

## What the extension handles

When an Agent asks for it, the extension opens pages, reads them (address, title, text and the page's structure), takes
screenshots, clicks, types, presses keys and scrolls, in the tabs of the “Loop Now” group. It passes those results to the
Loop Now app on your computer, which shows them in the Agent's conversation and keeps them in its records there.

Before an Agent opens a page or acts on one, Loop Now asks you, unless you allowed that Agent on that site or gave it
full access.

## What it keeps in Chrome

- The address of your Loop Now and the key it connects with (Chrome's local extension storage).
- The list of tabs in the “Loop Now” group and which Agent each belongs to (session storage, cleared when Chrome
  closes).

Removing the extension removes both.

## How it finds Loop Now

The Loop Now app installs a small helper on your computer that Chrome starts for the extension (Chrome's “native
messaging”). The helper only reads Loop Now's address and key from a file in Loop Now's data folder and hands them to
the extension. On a computer without the helper, you connect the extension with a one-time code that Loop Now shows in
**Settings › Browser**.

## What happens in Loop Now

What the extension sends to Loop Now stays in Loop Now's data folder on your computer. The Agents are command-line tools
you installed and signed in to (such as Claude Code or Codex); what they send to their model providers while doing what
you asked is governed by those tools and providers. The Loop Now app's other features that use the internet, such as
remote access from your phone, are described in the [configuration guide](./reference/configuration.md#remote-access).

## This website

This website (loop-now.app) counts its visits with
[Cloudflare Web Analytics](https://www.cloudflare.com/web-analytics/). It sets no cookies and keeps nothing in your
browser. Cloudflare counts page views and how fast the pages load, with the rough location (country), the kind of
device and browser and the page you came from, only as totals; it builds no profile of you. Only the pages of this
website are counted, the demo included; the Loop Now console (also when you open it at your computer's own
loop-now.app address), the phone app and the Chrome extension are not, and send nothing to it.

## Questions

Loop Now's source code, the extension's included, is on [GitHub](https://github.com/AI-for-anyone/loop-now). Ask
questions or report a problem in its [issues](https://github.com/AI-for-anyone/loop-now/issues).

We will update this page when the extension or this website handles data differently; the date at the top says when it
last changed.
