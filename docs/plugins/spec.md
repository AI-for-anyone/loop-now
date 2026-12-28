---
title: Loop Now plugin manifest reference
titleTemplate: false
description: Look up the sections of a plugin manifest, check validation rules and prepare a rollout for your Loop Now plugin.
---

# Specification

The canonical plugin contract lives in the repository and is versioned with the code:

- [`plugins/SPEC.md`](https://github.com/AI-for-anyone/loop-now/blob/main/plugins/SPEC.md) — the full specification: package format, the `package.json` manifest (the `loopNow` section), the event catalog, hook kinds and timeouts, permissions, identity management, channels, and installation.
- [`api/plugin-host-protocol.md`](https://github.com/AI-for-anyone/loop-now/blob/main/api/plugin-host-protocol.md) — the stdio JSON-lines wire protocol between the server and the shared Node plugin host.
- [`plugins/sdk/README.md`](https://github.com/AI-for-anyone/loop-now/blob/main/plugins/sdk/README.md) — the `@loop-now/plugin-sdk` reference: typed event names, the delivery library with retries and HMAC-SHA256 signing, state and secrets access, and config helpers.

## Quick reference

### Manifest sections

| Section | Declares |
| --- | --- |
| `loopNow.id` | Stable plugin identity. |
| `loopNow.platform` | Entry file of the platform side, loaded into the shared host. Required: a plugin is its platform side. |
| `loopNow.events` | The event catalog entries the platform side subscribes to. |
| `loopNow.permissions` | API scopes the plugin may call (`state`, `inbox.send`, `identities.manage`, …). |
| `loopNow.configSchema` | Plain JSON Schema rendered as the plugin's configuration form; `x-secret` fields are write-only, `x-scope: project` fields can be overridden per project. |
| `loopNow.accounts` / `actions` / `http` / `schedule` / `channels` | Optional platform capabilities, each gated by the manifest. |

A `pi` section and `loopNow.mcpServers`, `loopNow.bin` and `loopNow.providerState` were the agent side, removed on 2026-11-28: a package with only those cannot be installed, and in a package that also has a platform side they are ignored (the manifest lists them in `ignoredAgentSide`).

### Validation

Before installing or publishing, validate a plugin directory against the host:

```sh
node plugins/host/dist/main.js validate <dir> --load
```

This reports manifest errors and any subscriptions or API calls the code makes outside what `loopNow` declares.

## Rolling out

Observation events, state, secrets, configuration, and the delivery library are available now. Interception and modification hooks, console action buttons, HTTP endpoints, schedules, channels, and plugin accounts are specified and being rolled out — check the spec for the current status of each capability.
