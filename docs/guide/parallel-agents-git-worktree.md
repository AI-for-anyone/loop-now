---
title: Run parallel AI coding agents with Git worktrees
description: Split a notes feature between two agents in Loop Now. Use a Git worktree per branch and a Node.js integration test to catch mismatched fields after the join.
---

# How to run two AI coding agents in parallel with Git worktrees

Two agents edit different files. Git merges them cleanly. The pin icon disappears anyway. One agent wrote `pinned` and the other read `isPinned`. Git has no reason to complain.

For this kind of change, I give the agents a shared example first. Then I ask the Loop Now Manager to fork a task into two branches and run one integration test when they rejoin.

## Write the test both sides can read

Create `check.mjs` in a practice repository. Each note has a string called `title` and a boolean called `pinned`. Both branches can read the test. Keep edits to the test out of their assignments.

```js
import assert from 'node:assert/strict'
import { rows } from './data.mjs'
import { label } from './view.mjs'
const notes = [
  { title: 'Inbox', pinned: false },
  { title: 'Plan', pinned: true }
]
const output = rows(notes).map(label)
assert.deepEqual(output, ['[pin] Plan', 'Inbox'])
assert.equal(notes[0].title, 'Inbox')
console.log(output.join(' | '))
```

Include the test in the starting commit of the practice repository so both branches get it. The two imports are still missing. Save the test run for the join.

## Give each branch a file

Follow [Getting started](/guide/getting-started) to set up a project, a Manager and two coding agents. Add your practice repository to the project and send this to the Manager.

```text
Start a task with a Git workspace from the commit containing check.mjs.
Check that both branches will have the test, then run them in parallel.
Keep the acceptance test intact. Notes use title and pinned.
Data branch owns data.mjs only. Export rows(notes). Return a new array,
pinned first, with stable order within groups. Leave the input unchanged.
View branch owns view.mjs only. Export label(note). Prefix only pinned
titles with "[pin] " including the space.
Join the branches and run node check.mjs. Report the output and changed files.
Report conflicts before resolving them. Stop on the task branch.
Do not push or merge into main.
```

<figure style="max-width:360px;margin:24px auto">
  <div style="position:relative;aspect-ratio:360 / 500;overflow:hidden;border-radius:10px">
    <img src="/home/shots/task.en-1440.webp" alt="Backend and web branches run in parallel before the join in a Loop Now demo task" style="position:absolute;max-width:none;width:400%;left:-76%;top:-66%" />
  </div>
  <figcaption>A close look at the fork and join in the demo workflow. This exercise stops before any pull request.</figcaption>
</figure>

A task with a Git workspace gets its own branch. Each parallel branch gets a separate worktree off that branch. At the join, Loop Now tries to merge the changes into the task branch. The agent at the join handles conflicts. [Plain folder copies have no automatic merge](/guide/concepts).

## Break one field on purpose

Once both files are in the task workspace, run `node check.mjs` there. Expect `[pin] Plan | Inbox`. To try it by hand, use these two implementations.

**data.mjs**

```js
export function rows(notes) {
  return [
    ...notes.filter(note => note.pinned),
    ...notes.filter(note => !note.pinned)
  ]
}
```

**view.mjs**

```js
export const label = note => note.pinned ? '[pin] ' + note.title : note.title
```

In the view, change `note.pinned` to `note.isPinned` and run the test again. Plan still sorts first, but its prefix disappears and the assertion fails. Change the field back and rerun the test.

That is how I decide where to split a task. If both sides need to change the same data structure, settle the fields and the expected output first. Even a two-row example gives the agents something concrete to agree on.

For another check after the join, try [a separate Codex review of Claude Code changes](/guide/claude-code-codex-review) or [explore the demo workspace](https://loop-now.app/demo/?lang=en-US).
