---
title: How to review Claude Code changes with Codex
description: Set up a Claude Code implementation step and a separate Codex review in Loop Now. Try a two-note sorting bug, a regression test and one round of fixes.
---

# How to have Codex review Claude Code changes

I wrote two tests for a pin-to-top feature. The first passed. The second failed because it checked something the first one missed. **What happened to the original list?**

To give Codex a fresh look at a Claude Code change, set up two agents in Loop Now. Ask the project Manager to run the implementation first, pass the work to the reviewer, and send a failing example back for one fix.

## Reproduce it with two notes

Save this as `check.mjs` and run `node check.mjs` with Node.js. The bug is intentional.

```js
import assert from 'node:assert/strict'

const pinFirst = notes =>
  notes.sort((a, b) => Number(b.pinned) - Number(a.pinned))

const notes = [{ id: 'a', pinned: false }, { id: 'b', pinned: true }]
const output = pinFirst(notes)
assert.deepEqual(output.map(n => n.id), ['b', 'a'])
assert.deepEqual(notes.map(n => n.id), ['a', 'b'], 'input order changed')
```

The first assertion checks what the user sees. The pinned note, b, comes first. The second checks the input and finds `['b', 'a']`. Turn off pinned-first mode and the original order is already gone.

## Give the reviewer its own step

1. Follow [Getting started](/guide/getting-started). Check that Claude Code and Codex are both available under **Global settings › AI coding tools**.
2. Designate a Manager in a practice project. Add a practice repository with `check.mjs`. Set up two agents, one running Claude Code for implementation and one running Codex for review.
3. Send the task below to the Manager. To try the review without giving away the answer, keep the first assertion in the file and set the second aside for now.

```text
Create a task in the practice repository. Pinned notes come first.
Keep the order within each group and leave the input unchanged.
Have Claude Code check or finish pinFirst and run node check.mjs.
Give Codex a separate read-only review step. Do not edit the files.
Look for an input that passes the current tests but breaks a requirement.
Give me a runnable assertion and the actual result.
If there is a bug, send the example back for one fix and have Codex review again.
If the issue remains, stop and ask me. Do not push or merge.
```

![Switching an existing conversation from Claude Code to Codex in a Loop Now demo project](/home/shots/runner.en-1440.webp)

The screenshot shows a handoff inside one conversation. That works well when you want to continue coding. For a fresh review, put the acceptance criteria in the task and give Codex its own step. Each step starts with a clean conversation by default.

I ran the task twice on December 28, 2026. With the text above, Claude Code spotted the bug itself, and Codex found nothing left to report. To watch the send-back happen, replace the Claude Code line with this one.

```text
Have Claude Code only run node check.mjs the first time and leave pinFirst as it is.
```

This time Codex came back with four notes whose input had changed from a, b, c, d to b, d, a, c. Claude Code fixed it once, and the second review passed.

## What makes the review useful?

I look for a counterexample I can run. In this case `sort()` changes the array in place. Restore the second assertion and replace the implementation with these two lines.

```js
const pinFirst = notes =>
  [...notes].sort((a, b) => Number(b.pinned) - Number(a.pinned))
```

Run `node check.mjs` again. Both assertions should pass. For one more check, take a, b, c, d and pin b and d. The expected order is b, d, a, c. The test verifies the code. What a particular model catches will vary.

Ready to work on two modules at once? Try [parallel agents with Git worktrees](/guide/parallel-agents-git-worktree) or [explore the workspace in your browser](https://loop-now.app/demo/?lang=en-US).
