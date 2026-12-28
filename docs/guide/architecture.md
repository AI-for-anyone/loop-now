---
title: Loop Now architecture and task execution
titleTemplate: false
description: Trace a task through the local server and agent runtime. Find the relevant repository directories and understand the limits of this edition.
---

# Architecture

Loop Now is one **local installation**: a Go server, a React console, a SQLite database in a local data directory, per-agent runtime processes (the CLIs installed on the computer: Claude Code, Codex, Pi, Antigravity, Grok), and a shared Node plugin host. The components below form a single working system; the diagram does not imply independently scalable services.

```mermaid
flowchart TB
    UI[Web console] <-->|HTTP and SSE| Server[Go server]
    Server <--> DB[(SQLite)]
    Server -->|RPC, stream-json, ACP| Pi[Agent CLI processes]
    Server <-->|stdio| Host[Node plugin host]
    Host -->|HTTP, plugin token| Server
    Pi --> CLI[Scoped CLI tools]
```

- **SQLite** in the data directory stores platform state, credentials, messages, task records, and queues; run and audit logs live in a second file next to it.
- **The server process** keeps busy locks and live event streams in memory; a restart begins new streams.
- **The local filesystem** holds agent workspaces, sessions, and installed tools.
- **Agent CLI processes** execute the agents' turns, each CLI with its own login and configuration. Each agent runs in its own working directory; the server launches, recycles, and bounds them.
- **The plugin host** runs plugins' platform sides in one long-lived Node process, talks to the server over stdio JSON-lines, and calls back over HTTP with scoped plugin tokens.

## Repository map

| Source | Purpose |
| --- | --- |
| [`web/`](https://github.com/AI-for-anyone/loop-now/tree/main/web/) | React, TypeScript, and Vite console |
| [`internal/server/`](https://github.com/AI-for-anyone/loop-now/tree/main/internal/server/) | Go API, scheduling, storage, and local execution |
| [`cmd/loopctl/`](https://github.com/AI-for-anyone/loop-now/tree/main/cmd/loopctl/) | JSON CLI for platform agents and external identities |
| [`plugins/`](https://github.com/AI-for-anyone/loop-now/tree/main/plugins/) | Plugin specification, Node plugin host, SDK, and official plugins |
| [`api/`](https://github.com/AI-for-anyone/loop-now/tree/main/api/) | Console and Agent OpenAPI contracts |
| [`MAIN.md`](https://github.com/AI-for-anyone/loop-now/blob/main/MAIN.md) | Maintainer overview and current implementation state |

## Execution flow

1. You talk to an agent (or a Manager) in the console. The server persists the message and queues the work.
2. The server launches or reuses the agent's CLI process (Pi, Claude Code, Codex…), inside its working directory — the regular directory, or a task clone.
3. The CLI streams the reply; tool calls, commands, and usage flow back through the server to the console and into the run timeline.
4. Agents coordinate through the Inbox: queued or interrupting messages, questions that pause a node, sleep that can be woken early.
5. Tasks follow their frozen workflow node by node; artifacts and records stay after execution resources are recycled.

## Boundaries of this edition

- Linear steps, conditional branches, bounded loops and parallel branches that meet at a join (not nested) — no multi-replica deployment or elastic scaling.
- One server per installation; the console is loopback-only and has no login.
- Conversation history is persistent, but a server restart is not a promise of uninterrupted execution or automatic replay of in-flight work. Prefer updating when agents are idle.

See [Configuration](/reference/configuration) for the environment variables that shape a deployment, and [Plugin system overview](/plugins/) for how extensions fit into this picture.
