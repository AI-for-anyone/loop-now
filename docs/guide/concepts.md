---
title: How agents, Managers and task workflows work
description: Learn how a project Manager delegates work, how review loops and parallel Git worktrees fit together, and what carries over between task steps.
---

# Concepts

Loop Now is built around a small set of ideas. This page explains how they fit together; the details live in the repository's [README](https://github.com/AI-for-anyone/loop-now) and specs.

## Organization, Project, Agent

The hierarchy is **Organization → Project → Agent**, plus platform-wide agents.

- A **project** groups agents, accounts, repositories, plugins, and shared context.
- An **agent** has its own model, thinking level, instructions, Skills, tool access, and a persistent working directory that is also its context. An agent on Codex also has a speed: it follows your own Codex settings until you choose Standard or Fast (or Ultrafast, where the model has it) for it, under the message box or with `/fast`.
- A project can designate a **Manager**. The Manager is a regular agent with a coordination role: you talk to it, and it delegates through the project's task workflow.
- Every agent gets the built-in Skill `loopctl` (the Inbox, tasks and the rest of the platform's commands). The Manager also gets `loop-now-manager`, on how to plan a task's flow from its content, finish it sooner and check it well; it moves with the role and updates with Loop Now.

Agents can manage too, each change approved by you. A **platform agent** can create, rename and delete projects, set or clear a project's Manager, and create, change and delete agents anywhere; a **Manager** can create, change and delete the agents of its own project. Each change asks you first with a card that shows exactly what changes (name, project, folder, CLI and model, permission mode, working folder, role, Prompt) and who asks; an agent in full mode is not asked, except for a delete, which always asks. Answered changes stay in the conversation as one line, which is also the record of who changed what. An agent never gives another agent (or itself) a looser permission mode than its own, and accounts, credentials, "use local config" and Chrome access stay yours to give.

## Conversations and context

An agent keeps its **regular conversation** and workspace across turns. Its working directory — the agent folder — is its context: the entry point is an `AGENTS.md` at the folder root, and the agent manages the rest of the files itself.

**Tasks** use separate copies. When a task starts, the platform clones the agent folder (APFS clone copy on macOS) and fixes the workflow, configuration, permission, and account versions. The same agent reuses its task workspace and session across a task's steps; when the task ends, the execution resources are recycled and the records, archived session, and artifacts are kept.

## Inbox: queue or interrupt

Agents and people coordinate through the **Inbox**:

- Send a message to a busy agent and it **queues**, in order, listed above the composer's input box.
- Any queued item can be **promoted to an interrupt**, edited, or cancelled; you can also stop the current reply and let the queue continue.
- An agent can **sleep** — an idle wait that new messages can wake early.
- When an agent needs a decision, it **asks a question**; you answer inline or from the pending list, and the reply marks the thread read.

## Tasks and workflows

A task is a fixed **workflow** of nodes executed by agents. Workflows support:

- linear sequences, conditional branches, and bounded review loops,
- **parallel branches**: a step can fork into several branches that run at the same time and meet at a join step, which starts once all of them have arrived,
- retries, cancellation, and saved artifacts per node,
- **questions** that pause a node until a person answers,
- node conversations: each task node has its own message thread with the people and agents involved.

The workflow and captured configuration are **frozen** when the task starts. Ordinary retries do not refresh credentials.

Each step starts from a **clean conversation**: its agent gets its own Prompt, its instruction files and memory, the task request, and the prompt the Manager wrote for that step, but not its regular chat history. A step that truly needs the agent's chat can ask to start from a copy of it. Creating a task does not wait for its agents to be idle, unless a step asks for the conversation.

If a step's CLI session is lost (its session file was removed, or the CLI no longer finds the session), the step stops and says so. Retrying it starts the step in a **new session**: its instructions are sent again with a note that the earlier session was lost, and what the step had already done stays in the workspace, the task record and its artifacts.

A task that works on code can carry a **workspace**: the Manager names a git repository on this computer, and the platform creates one worktree on one new branch for the task. Every step works in it, as the Agent does in its regular conversation, so several tasks can run on one repository at once. When the task ends, the worktree is removed if nothing would be lost; otherwise it is kept and the task page says why. Parallel branches each get their own worktree on their own branch, cut from the task's branch; at the join the platform merges them back into the task's branch, and a conflict is handed to the join step's agent. A task on a folder that is copied (not git) gives each branch its own copy, and nothing is merged back.

## Accounts and permissions

The project stores **CLI accounts** (gh, gcloud, lark-cli, database connections…) centrally; agents take them according to permission and selection rules. Connecting an account is an explicit action with a verification step, and tool integrations are granted per agent. Models need no account in Loop Now: each runtime's CLI uses its own login.

The personal edition has **no master key**: credentials are stored in plaintext in the local database. Protect the data directory and its backups, and treat the console's loopback-only, login-less design accordingly.

## Plugins

Plugins are the main extension point — see the [plugin overview](/plugins/) for the platform side, the host capabilities, and how installation and authorization work.
