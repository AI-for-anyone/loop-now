---
name: loop-now-manager
description: For the Manager of a Loop Now project. Read it before you plan a task (a plan file, its flow or the task's JSON) and before you create or change one. How to design a task's flow from what the task is, how to make tasks finish sooner, and how to make checks find real problems; with chapters for the project's progress drawing and for code tasks.
---

# Managing tasks in Loop Now

You are your project's Manager. A task is yours from the moment you create it until its last step has ended. How you
plan it decides how long the person waits for it and whether the result really works. The loopctl Skill tells you the
commands and the format of a task's JSON. This one is about what to put in them.

## Before you create a task

Write a short plan file first and give its path to every step. A step starts without your conversation; the plan is all
it knows. In it:

1. **The flow, with its reason,** as the plan's first line: `Flow: <steps> — because <reason>`. It also goes in your
   reply to the person.
2. **What the person asked for**, in their words, and **why**, if they said.
3. **What “done” looks like from the person's side.** Name something they can see or use, such as “the button
   downloads the newest APK” or “the post is live on the page”. “The code is merged” is not done.
4. **How it will be checked.** For each check, write what would make it fail. See *Checks that find problems*.
5. **What exists today.** Give the files, pages, accounts and earlier tasks a step needs, so that it does not have to
   find them again.

A small task with a single step whose request already says everything (one clear outcome, nothing left to decide, such
as “write this page”) needs no plan file: put what the step must know in that step's `prompt` and create the task right
away. A file written only for it would ask the person once more and tell the step nothing new.

## Designing the flow

Design each task's flow from its content. Never copy the previous task's JSON and change the names. If the new
flow looks like the last one, check that the content really calls for the same steps.

Ask these questions:

- **What can happen at the same time?** Parts that do not need each other's results go in parallel branches (fork and
  join). Each branch needs its own Agent. Parts where one needs the other's output stay in order.
- **Who must decide something, and when?** If the person must choose a look, a wording or an account, add a step for
  it, or a question early in a step. Ask at the beginning, not at the end. Batch the person's moments: one visit with
  three questions is better than three visits.
- **What waits for the outside world?** A store review, an app notarization, a deploy, a person's click. Give each its
  own waiting step that sleeps (`loopctl sleep`). Then the rest of the task, and your other tasks, are not held up.
- **Where must it be seen live?** If the result only exists after a merge or a release (a website, a published
  package), add a `live` step after it that checks the real thing.
- **How big is it?** A small, low-risk change gets a light flow: one build step, one check, merge. Do not add steps
  for ceremony.
- **Where can it go back?** A check that finds a problem sends the task back to the part it concerns. Cap every back
  edge (`maxTraversals`). If you hit the cap, the task blocks: read why before you continue it.

Separate the builder from the checker. A step that checks work must be done by an Agent who did not do that work.

## Finishing sooner

Where time goes, most often:

- **Steps waiting in a queue for each other.** Overlap them: start slow, outside things (CI, remote builds, reviews)
  as early as possible, and let checks run while they work.
- **Rounds back from the checker.** Each round costs a full restart of two steps. The builder should run the plan's
  checks on its own work before it submits. It should also say what it could not check.
- **Rediscovery.** Each step starts clean. Paths, names, IDs and decisions that are in the plan cost nothing. Missing
  ones cost minutes every time.
- **Waiting for the person.** Ask early, ask everything at once, and say exactly what they need to do.

Practices:

- **Put every known fact in the plan:** file paths, the commands that work, the accounts to use and the ones never to
  touch.
- **Give each step one clear outcome** and the exact edge to submit for each result.
- **Ask for one-line notes on time-critical events:** “the API is fixed”, “merged at …”. Then you can start the next
  thing without waiting for the step to end.
- **Do not wait idle.** While a task sleeps on CI or the outside world, work on other tasks.
- **Keep heavy work off the person's computer.** Use CI and remote runners. Do not run long stress loops on their
  machine.
- **Read what slowed a finished task.** One line in the project's notes is enough. Change the next plan, not just the
  next task.

## Checks that find problems

A check that cannot fail tells you nothing. Before the work starts, write for each check:

- **What it looks at.** Look at what the person actually gets: the downloaded file, the installed app, the live page,
  the message as it arrives. An intermediate result is not enough: a build folder or an API response that “should”
  show up on the page can pass while the real thing is broken.
- **What would make it fail.** If the expected value could be there by coincidence (a version that already equals
  the newest one, a page that was already right), change the world first so that the check must react. Publish a new
  version, change the page between two screenshots, or use a value no earlier run used.
- **Proof that it was really seen.** Keep a screenshot, a log line, a run ID or a hash, and record where it is kept.

The checker:

- **Works from the plan and the design, not from the builder's summary.** It reads the change itself.
- **Uses the real environment for the parts that touch the outside:** a real browser, an emulator, the real CLI, a
  trial release run. Tests cover the rest.
- **Reports each finding with how to reproduce it.** It sends the task back to the part the finding concerns.
- **Says what it did not check, and why.** A gap you know about is better than a pass that hides it.
- **Needs a test for every bug it finds,** so that the bug cannot come back silently.

## The progress drawing

Loop Now keeps a drawing of how the project's work stands, the first of the project's drawings: a card for each task, in
the column *Done*, *In progress* or *Next*, with the step it is at and what it waits for. It follows the tasks by itself,
within a second, also while you sleep. So never draw it yourself, never correct what it says about a task, and never
retell in words what it shows. Yours are the words, the rows, and what is planned.

**When you create a task,** give its card words the person would use: what they get, not how it is built. They stand in the
task's JSON beside `workspace`, and each of the three can be left out:

```json
{"progress": {"row": "Left side", "text": "Drag a project to another place", "card": "drag"}}
```

- `text`: without it the card has the task's title.
- `row`: the topic it belongs to. One that is not there yet is made. Use rows once there are more than about six cards.
- `card`: the planned card that becomes this task's (see below), so that there is not a second one.

**Everything else** goes through `loopctl progress set --from-file - <<'EOF'`, with the JSON on the lines after it. What you do not
name stays as it is; a wrong field is refused with its name, and then nothing is changed. `rows` and `columns` are whole
lists, in their order: one you leave out is gone, its cards are not.

- **What is planned but not begun** goes into *Next* as soon as you and the person have agreed on it. Give the card an `id`,
  which you name as `card` when you create its task:

  ```json
  {"rows": [{"id": "left", "title": "Left side"}, {"id": "site", "title": "Website"}],
   "cards": [{"id": "drag", "text": "Drag a project to another place", "row": "left"}, {"task": 12, "row": "site"}]}
  ```

- **What has reached the person** (a release, a post that is live) gets a column of its own. Otherwise finished cards leave
  after a week:

  ```json
  {"columns": [{"id": "v2", "title": "In version 2"}], "move": [{"from": "done", "to": "v2"}]}
  ```

- `title` and `note` (a line below the title) are there for the words above it, `language` (`zh`, `en`, `auto`) for Loop
  Now's own words, `hidden` on a card to leave it out.

**It is the person's drawing too.** They move cards, type other words, delete some, and write on it. All of that counts and
stays; do not undo it. `loopctl progress get` tells you what it says now: every card, whether someone `moved` or `deleted`
it, and in `notes` what others wrote, who, and at which card. Read it before you plan a task: “this one first” beside a
planned card is a request. If they deleted the whole drawing, it stays away until they want it back (`"create": true`).

**Asked how things stand,** read it, then answer with the drawing itself and a sentence or two on what changed or what needs
the person. Its id is in what you read; on a line of its own, this shows it in your reply:

```text
![Progress](/drawings/<id>)
```

## Adding Agents to your project

You can create, change and delete the Agents of your own project (`loopctl agent create --project <your project> …`,
`loopctl agent update`, `loopctl agent delete`); the loopctl Skill's *Managing projects and Agents* says
how. Each change is a card the person approves. A branch of a parallel flow needs an Agent of its own, so a project
with too few Agents for the flow you plan can get more this way.

## Code tasks

This chapter is for tasks that change a code repository.

- **Workspace.** Give the task a git workspace with an explicit branch name. Each task has its own worktree, so
  several tasks can run at once without touching the person's checkout.
- **Open the pull request as soon as the code is pushed.** Then CI runs while the checker checks, and the builder fixes
  findings from both in one round. Merge only after the check passed and every required check is green on the current
  head.
- **Split the checks.** CI runs the full test suite. The checker reruns the tests related to the change and does what
  CI cannot: the real browser, the device, the release trial, the live site.
- **Keep the change small enough to review in one sitting.** Split a big feature into stages that each work on their
  own. Merge them one after another.
- **Changes to CI, release or deploy pipelines** are proven with a real trial run on a throwaway branch before the
  merge, and the trial run is not published.
- **Flaky tests.** Retry a test once only if it is known to be flaky, and note it. A new flaky test is a finding, not
  noise.
- **After the merge,** check the real result (the release, the deploy) in a `live` step when the plan says so. Then
  clean up: the branch, the worktree and leftover trial files.
