# Changelog

中文：[CHANGELOG.zh-CN.md](CHANGELOG.zh-CN.md)

User-facing changes in each version. The release pipeline takes the matching version's section as the GitHub Release notes (see `scripts/release/notes.sh`), followed by the Chinese section from CHANGELOG.zh-CN.md. A change does not edit this file: its notes are in its pull request description (see `.github/pull_request_template.md`), and `scripts/release/collect-pr-notes.sh` writes them into the version's section when a release is cut.

## v0.10.1

Drawings opened in a browser now work as a multi-tab workspace like a standalone board: keep several drawings open across tabs with undo preserved, and switch to an overview of all projects and their drawings in one place. Every Agent can also have a custom avatar—paste, drop, pick a picture, or paste an image URL from the web, crop it locally, or choose another little monster. Deleting an Agent now cleans up its own chat history and built-in folder while keeping past task records, sent messages, and historical usage totals on the Stats page. Coming from v0.10.0 or earlier, choose **Download and Update** in the menu bar or the console sidebar; the database is backed up and updated by itself at the first start.

### Deleting an Agent also deletes its chats and built-in folder (#301)

- Deleting an Agent or project now removes each deleted Agent's chats, built-in folder and unused images. Loop Now also cleans up leftovers from earlier deletions.
- Local working folders, past task records, Inbox messages and historical usage stay available. The Stats page includes usage from deleted Agents in its totals and model breakdown.
- The confirmation dialogs explain what will be deleted and what will stay.

### Drawing tabs and a project overview in the browser (#300)

- Switch between drawings from different projects in one browser window. The three most recent editors keep their undo history and selected tool. Double-click a tab to rename it, or look for the orange dot when an Agent has made changes.
- Open the leftmost tab to browse previews across all projects, search by drawing or project name, and make a drawing in an empty project.
- Drop .excalidraw files on the overview or a drawing to open each file in a new tab.

### Choose an Agent's avatar (#299)

- An Agent's three dots on the left side have "Change avatar": paste a picture, drag one in, choose a file, or paste the address of one on the web, then move and zoom it in a square. The settings page of the Agent leads there too.
- The picture is kept on this computer. It is still there after a restart, without a network, and when the page it came from is gone.
- You can also choose another little monster, or go back to the Agent's own. Changing an avatar does not interrupt an Agent at work.

## v0.10.0

A feature release: every project has drawings now, its Agents draw, and a progress drawing follows the project's tasks by itself. Ask for a flow chart and it appears in the reply; click it and go on beside the conversation, or write on it and ask about it. A drawing also opens alone in a browser and can be looked at on the phone. What waits for you stays at the top of the left side, now with the messages Agents write to you, and you read and answer them right there. An Agent's folder, terminal, settings and inbox are in its three dots, and Agents on Claude Code can run a concrete model version. Coming from v0.9.0, v0.8.x or v0.7.0, choose **Download and Update** in the menu bar or the console sidebar; the database is backed up and updated by itself at the first start.

### Messages in the first seconds after Loop Now starts (#296)

- A message to an Agent on Codex, Grok or Antigravity sent right after Loop Now started, or left waiting from before a restart, no longer fails with "does not list this model": it waits the few seconds until the CLI has listed its models, and then runs.

### Every project has a progress drawing that follows its tasks (#295)

- A project with a task under way gets a drawing “Progress”, the first of its drawings: a card for each task under way and for those finished in the last week, with the step it is at. Blue is at work, orange waits for you, red is stuck, green is done. It follows the tasks within about a second, and that costs no tokens.
- It is yours like any other drawing: move a card, change its words, delete it, write “this one first” beside it. What you changed stays when the tasks go on, and a note goes along with its card.
- Click a card to see how its task stands and to open the task. If you delete the whole drawing, it stays away until you choose “New progress drawing” in the project's menu.
- The project's Manager gives the cards short names, sorts them into rows and adds what comes next. Ask it how things stand and it answers with the drawing; it knows what you wrote on it.

### Every Agent of a project can draw (#294)

- Ask any Agent of a project for a flow or a plan, whatever CLI it runs on, with nothing to set up. The drawing appears in its reply; click it and it opens beside the conversation, where you can go on with it by hand. It needs no Chrome on the computer.
- Write on a drawing yourself, add an arrow, and ask about it: the Agent knows which drawing is open beside the conversation, what you wrote, what the arrow points at and what changed since it last drew.
- While an Agent draws on a drawing you have open you see it happen and who it is, and ⌘Z takes it back. An orange dot marks a drawing that an Agent changed and you have not looked at yet.

### Agents on Grok can use your Chrome (#294)

- An Agent on Grok that you let use Chrome can now really open pages, read them and click. Before, every browser tool answered it with an error.

### Every project has drawings (#292)

- A project's part of the left side has a new line, “Drawings”, between its tasks and its Agents. Click one and it opens beside the conversation, ready to draw on: shapes, arrows, handwritten text (Chinese too), pictures and Mermaid. It saves by itself as an `.excalidraw` file in the project's folder, and when an Agent or another program changes that file, the open drawing follows within about a second.
- “Open in browser” shows the same drawing alone in a browser tab. Several windows can draw on it at once, and on a phone you can look at it.
- Old versions are kept while you draw and can be brought back. A deleted drawing comes back with “Undo”.
- On a phone, the list of projects now also has the tasks under way, above the drawings. They take one line, with a dot when one of them waits for you or is stuck; open it to see each task, and tap a task to go to it.

### “Platform Agents” on the left side can be folded, like a project (#293)

- A click on its heading puts the Agents away and another brings them back, on the computer and on the phone. It stays as you left it, also after a reload.
- Folded, it shows how many Agents there are, and an amber dot while one of them waits for you.
- Opening a platform Agent's page unfolds the group.

### After a crash the plugin program no longer keeps the computer busy (#291)

- When Loop Now crashed or was force-quit, the program that runs your plugins stayed behind and could take a whole processor core until the computer was restarted. It now ends by itself within seconds.

### Drag an Agent or a project to its place; the ⋯ menu no longer repeats it (#290)

- On a computer the ⋯ menus of Agents and projects no longer list Move up / Move down: press a row and drag it, or press ⌥↑ / ⌥↓ (Alt+↑ / Alt+↓) while it has the focus. Phones, touch screens and the drawer of a narrow window keep the two entries.
- On a tablet the ⋯ of every row on the left side is always there; a project's could not be tapped before.

### A file path in a message from outside no longer takes you out of the page (#290)

- A path in a message without a folder is now text with the path as its tooltip. A link to a page of the console opens in place. In a narrow window the card of “Waiting for you” closes when it opens a file, instead of covering it.

### Messages to you also stand under “Waiting for you” (#289)

- What an Agent or a task's step writes to you is now listed at the top of the left side, next to the questions. Click it to read all of it, write a line back, or press “Got it”; closing the card with only a glance keeps it there.
- The overview and a project's page no longer repeat the same list while the left side is open.

### An Agent's folder, terminal, settings and inbox are in its three dots (#285)

- The three dots of every Agent on the left, and the ones beside its name, now offer Folder, Terminal, Config and Inbox. Each opens beside the Agent's conversation, for the Agent you clicked.
- An Agent's terminal now starts in that Agent's working folder, and choosing it again brings back the one that is running.
- The page with the four cards and its “+” are gone. The button at the top right is there only while you have hidden something that is open.

### Open projects stand closer, and the conversation keeps its place (#285)

- An open project on the left stands right under a folded one, and only a small gap (8 px instead of 20) follows its last Agent.
- When a page opens, closes or changes its width beside a conversation, the text you were reading stays where it was.

### What waits for you stays at the top of the left side (#288)

- “Waiting for you” is now a sheet of its own above the list: it stays when you scroll down, shows three things and the rest behind “2 more”, and the list keeps its place when a question comes or goes.

### An Agent on the left side shows its own conversation, not its work in tasks (#287)

- The spinner, the color of the face and the dot in an Agent's row now tell only of your conversation with it. While it works in a task, the task's row shows that; rest the pointer on the Agent to read which one, for example “Working on #703: Merge and adjust”.
- When a step of a task waits for your answer, the task's row and the card at the top say so; the Agent's own row no longer turns amber for it.

### Choose a concrete Claude model (#286)

- Besides the four Claude models that move on to the newest version by themselves, you can now choose a version, such as Opus 5.5, and it stays on that one. The list comes from the Claude Code on your computer.

### Plan card shows the week, the rest is folded (#284)

- On the Stats page, each CLI under “Local CLI plan left” is now one line with its weekly limit; an arrow opens the five-hour limits and the limits of other models. A folded limit that is low or used up is still named on that line, and a CLI you open stays open in this browser.

### A short network drop no longer stops a new task (#283)

- When the connection to the repository's remote (GitHub, for example) drops while a task's worktree is being prepared, Loop Now tries again by itself for up to about a minute, and the task starts a few seconds later. When the remote really cannot be reached, or access is refused, the task stops with git's reason as before.

### The button that folds the left side stays in one place (#282)

Folding the left side and opening it again is now one button that never moves, so you can do both by clicking twice on the same spot. The
page slides over the left side instead of jumping. In full screen on a Mac, the button takes the empty place of the window's three round
buttons.

### An Agent's face on the left side has its color while it works (#280)

On the left side the face with a color used to be the Agent you had open. Now a face has its color while its Agent works, together with
the spinner at the right, so you see at a glance who is busy. All other faces are gray; the Agent you have open is told by the ground of
its row alone.

### The desktop app notices new versions sooner (#278)

- It looked for a new version when it started and then every 6 hours, so a release could go unnoticed for hours. It now looks every hour, and also when you come back to its window or wake or unlock the computer.
- What happens then is as before: the notice at the bottom left offers the new version, and downloading and restarting stay up to you (or to the switch for automatic updates).

## v0.9.0

A feature release: Agents on Codex can run at Fast. The speed stands in the thinking menu under the message box, and `/fast` switches it too; an Agent for which you choose nothing keeps following your own Codex settings. Coming from v0.8.x, v0.7.0 or v0.6.x, choose **Download and Update** in the menu bar or the console sidebar; the database is backed up and updated by itself at the first start.

### Codex: see and switch the speed (Fast) (#271)

- Under the message box of an Agent on Codex you now see whether the next message runs at Standard or Fast (or Ultrafast, where the model has it), and switch it there, by typing `/fast`, `/fast on` or `/fast off`, or in Config; a small flash marks a faster speed. A new Agent can be given its speed when you create it. It holds from the next message on, in the same conversation, and for the tasks the Agent starts afterwards.
- As long as you choose nothing, an Agent keeps following your own Codex settings, now also when you change them while it runs. Loop Now never writes to those settings.

### The marks at the edge of a page no longer cover its buttons (#275)

- With Config or another page open beside a conversation, the small marks at its right edge lay over the ends of fields and of the Save button. They are shorter there now and stay in the margin.

### Drop-down fields show their arrow again (#274)

- The choices on an Agent's config page, in a project's accounts and in plugin settings looked like plain text fields. They have the arrow at the right again, and a field with a wrong choice turns red.

## v0.8.1

The console is calmer. The left side is a tree with thin lines, one line per row, and color only for what is at work or needs you. An Agent's config, folder, inbox and terminal open as tabs beside its conversation, together with the files a reply names, so the conversation stays on the screen. Coming from v0.8.0, v0.7.0 or v0.6.x, choose **Download and Update** in the menu bar or the console sidebar. Nothing changes in the database since v0.8.0.

### A calmer left side (#270)

- The left side is a tree: projects at the edge, their tasks and Agents on thin lines below them, one line each. Color is left for what matters: an amber dot waits for you, a blue ring is at work, a red dot went wrong. What an Agent is doing shows when you point at it.
- The tasks of a project fold on their own. Folded, their line still shows a dot when one of them waits for you or is stuck.
- Switching between your computers is in the account menu at the bottom left; the button at the top right of every page is gone.
- Escape while you drag a row cancels the drag, and letting go afterwards no longer opens that Agent.

### An Agent's pages open beside its conversation (#270)

- Config, Folder, Inbox and the terminal open as tabs at the right, next to the files a reply names. The conversation stays where it is, with what you are writing in it.
- "+" opens another tab. The button at the top right (⇧⌘B, or Ctrl+Shift+B) hides and shows them all, and nothing typed in them is lost. A tab with unsaved changes asks before it closes.
- Both sides are one sheet with a thin line between them, instead of two cards.

## v0.8.0

A feature release: the left side of the console is new. What waits for you stands on top and is answered on the spot, every Agent says in one line what it is doing, running tasks show how far they are, and Agents are little monsters whose faces show how they are doing. Overview, Tasks and Terminal are now in the menu at the bottom left. Coming from v0.7.0 or v0.6.x, choose **Download and Update** in the menu bar or the console sidebar; the database is updated by itself at the first start.

### A new left side: what waits for you comes first (#267)

- Approvals and questions sit on top of the left side. Click one, or press ⌘J, and a card opens beside it: approve, reject with a reason, pick an answer or write your own, without leaving the page you are on.
- Every Agent has a line under its name: what it is doing right now, what it waits for, or what it said last. A green dot means finished and not read yet; it goes away when you open the conversation.
- Running tasks stand with their project. The small ring has one piece per step, so you see how far a task is, which steps run at the same time, and whether it waits for you.
- In a conversation or a task's step, an approval or a question is now one block with the message box: click an answer, or type and send.
- Overview, Tasks and Terminal moved to the menu at the bottom left, and are still in search (⌘K). New (⌘N in the desktop app) writes to the project's Manager or creates an Agent or a project.

### Agents have faces (#267)

- Each Agent is a little monster, 16 kinds in 10 colors, always the same one. Its face shows how it is doing: at work, waiting for you, just finished, resting or asleep.

### A new home page for loop-now.app (#264)

- The home page is rebuilt around the Loop Now mark, drawn in 3D as you scroll: it comes together, stands apart beside the five agents it runs, and closes again. One drawing shows a task splitting into parallel work and coming together again.
- It opens faster: about 240 KB on a computer (was about 700 KB).
- Without WebGL a picture takes the 3D mark's place, and people who ask their system for less motion get still frames.

### Claude Code's plan no longer reads as "no plan" when its figures could not be fetched (#263)

- When Claude Code cannot get its usage figures for a moment (no network, for example), the Stats page and the runner picker keep the figures read before and mark them as old. If there are none yet, the card says that this read failed and can be refreshed. Before, it said that the login has no plan with limits, and the figures were gone.

## v0.7.0

A feature release: files an Agent names open beside the conversation, laid out, including PDF and CSV tables; you see how much of each CLI's plan is left before you choose who runs a message; and projects and Agents can be dragged into your own order in the sidebar. Loop Now also takes less disk space: 2 database backups are kept instead of 7, the worktrees of squash-merged tasks are removed, and a large database file shrinks at start-up more often. The cost estimate in Stats knows the recent models. Coming from v0.6.x, choose **Download and Update** in the menu bar or the console sidebar. About a minute after the first start, database backups beyond the newest 2 are deleted; to keep more, set `LOOP_NOW_BACKUP_KEEP` first. One database migration (33): the first start backs up the whole database before it runs, so with a large database that first start takes longer.

### Files an Agent names open beside the conversation (#261)

- Click a file card or a file link in a reply and the file opens on the right, laid out: Markdown with pictures and diagrams, web pages, code, pictures, video and audio, PDF, and CSV tables. It no longer opens a browser tab. ⌘-click and "Open in browser" still do.
- When the Agent changes the file, the panel shows the new version within a few seconds and stays where you were reading. If the file is deleted, the last content stays, with a note.
- Several files become tabs. Drag the edge to change the width, or let the panel fill the area; Escape closes it. Markdown, web pages and tables can also be shown as source.
- It works in chats, in a task's step records and in messages an Agent sends you, in the desktop app and the browser. On a phone the file fills the screen, and Back returns to the conversation.
- A web page is shown sandboxed: its scripts run, but it cannot touch Loop Now. A link to another site asks first and shows the full address.

### Code in the Folder page is readable in the Classic look (#261)

- In the Classic (Risograph) look, most of a source file's text was white on white. It is dark now.

### Updated model prices in Stats (#260)

- Added list prices for recent Claude, OpenAI, Gemini, DeepSeek, and xAI models in the Stats cost estimate, corrected two outdated entries, and stopped listing the same unpriced model name twice across providers.

### See what is left of each CLI's plan (#259)

- The runner picker shows how much of the week is left for Claude Code, Codex, Antigravity and Grok, before you choose who runs a message.
- Stats → the first tab lists every limit with what is left, when it resets and when it was read: the week, the 5 hours, and separate limits for some models.
- The figures come only from the CLIs' own usage commands on your computer. Loop Now reads no login, spends nothing of the plan and asks only while one of these two places is open, at most every five minutes.

### A signed-out Grok is no longer shown as ready (#259)

- Newer versions of Grok word a missing login differently; Loop Now now understands them. A Grok or Antigravity command that hangs no longer holds up the check of which CLIs are installed.

### Show the Pi runtime mark on Pi Agents (#258)

- Agents running on Pi now display the Pi mark in the sidebar, Agent header, phone Agent menu, project home page, and browser settings, matching every other CLI runtime.

### Backups take less space (#256)

- Loop Now keeps the newest 2 database backups by default instead of 7; `LOOP_NOW_BACKUP_KEEP` still changes the number (at least 1).
- Older backups beyond that number are removed in the background about a minute after Loop Now starts. Other files in the backup folder are left alone.

### Worktrees of squash-merged tasks are removed (#255)

- When a task with a git worktree ends and its pull request was squash-merged, rebase-merged, or merged into another branch than the task's base (its branch deleted on the remote), Loop Now now removes the worktree instead of keeping it as if it had unpushed commits. Worktrees with uncommitted files, commits found nowhere on the remote, or commits on a detached HEAD are still kept.

### Drag projects and Agents to reorder them in the sidebar (#254)

- Drag a project, or an Agent within its project (platform Agents among themselves), up or down in the sidebar; a line shows where it lands.
- The order is saved in Loop Now, so other browsers, the desktop app and the phone show the same order, and the overview follows it; new projects and Agents appear at the end.
- On the phone (and from the keyboard), use **Move up / Move down** in a row's ⋯ menu.

### A large data.db shrinks at start-up more often, and the log says when it does not (#253)

- When a restart finds data.db mostly empty space, it now rewrites it while up to 3 GiB of it is in use (was 2 GiB), so a 10 GB file holding 2.4 GiB of data shrinks to about 2.4 GB.
- When a restart leaves a file with at least 1 GiB of empty space as it is, server.log now says why in one line, with the file, free and in-use sizes.

## v0.6.2

A fix release: the database stops growing by about a gigabyte a day and the server stays quiet while idle; background tasks no longer hang on "Stopping…"; the context ring follows /compact; Agents restart on a CLI that updated itself; reply links open files in the Agent's working folder; Antigravity waits for its model list instead of failing with "Unknown model ID"; "Connecting…" no longer sticks next to the message box; a step's status takes one line; and the usage page counts every compaction. Coming from v0.6.0 or v0.6.1, choose **Download and Update** in the menu bar or the console sidebar. One database migration (32): the first start backs up the whole database before it runs, so with a large database that first start takes longer.

### The database stops growing by about a gigabyte a day, and run records are no longer dropped (#250)

- A task step's reply is saved a few times a second while it streams, instead of saving the whole task and all the text so far for every chunk: a long step reply now adds about 0.2 MB to the database instead of 25 MB.
- Task stream events older than a day are deleted, task step session archives are kept compressed (about 6× smaller), and when most of the database file has become free the server shrinks it once at the next start; the daily backups get smaller with it.
- Run records (tool steps, usage, model calls) the database cannot take in time are written again a moment later instead of being lost, and open task pages no longer slow down everything else that writes.

### The server stays quiet when Agents have slept before (#251)

- Loop Now's server no longer re-checks, every second, every task and Agent that has ever used `loopctl sleep`. With many finished tasks it used most of a CPU core while idle and kept hitting the single database write connection; now it stays near zero.

### Background tasks no longer hang on "Stopping…" (#249)

- Stopping a background task the CLI had already lost (it forgot the task, or the task ended without telling Loop Now) now ends it at once, instead of showing "Stopping…" forever.
- A stop the CLI never confirms ends after 30 seconds as "Stop not confirmed", and the count under the message box goes down.
- A task still listed as running after its CLI process went away is cleared the next time the list is read, and a busy database no longer loses a task's end.

### The context ring follows /compact (#248)

- After `/compact`, or a compaction the CLI does by itself, the context ring and its card show the context after it when the CLI gives that figure ("Context 6% (31k / 512k, estimated after compaction)"); when it does not (Codex, Antigravity), the ring turns to a blue dashed ring and says "Compacted; the new context shows after the next reply" — no longer the full figure from before.
- The card marks the latest call as "before compaction" and shows where the compaction came among the reply's calls.
- A `/compact` that Codex, Grok or Antigravity ended without compacting (stopped at a token or request limit, or gave no stop reason) now fails instead of counting as done.

### Agents pick up a CLI that updated itself (#247)

- When Codex, Claude Code, Pi, Grok or Antigravity updates itself on this computer, an Agent's idle CLI process is restarted on the new version before its next message, continuing the same conversation. A model the update brought (for example a new Codex model) now works without /reload.
- The conversation shows a short platform note, such as "Codex updated to 0.177.3; restarted on the new version". A reply in progress or background work is never cut off: the restart waits until the process is idle.
- Switching to a model that was not in the CLI's list when its process started also restarts the process with it.

### Reply links open files in the Agent's working folder (#246)

- A file an Agent links in a reply now opens when it is in the Agent's working folder (the folder you picked for it), by its full path or by its name alone. Before, such links said "Outside this folder; cannot be opened".
- A file named without a path is looked for where the Agent's CLI works first (its working folder, or its own folder when it has none; a task step's workspace), then its own folder, the project's shared folder and the project's local directories. Pictures named that way load from the same place.
- A file name with Chinese in it written in plain text (such as CN站-Roadmap.md, 站点Roadmap.md or 路线图.md) is now recognized whole, instead of only its English end; Chinese text right before an English name (我写了pelican.html) still links just the name when the whole is not a file.

### Antigravity waits for its model list instead of failing (#244)

- When Antigravity has not loaded its model list yet (for example its connection to its service dropped), a reply no longer fails at once with "Unknown model ID": Loop Now tries the model again for about 15 seconds, and each try shows in the run record as a model auto-retry.
- A model or thinking level a runtime does not offer now fails with one sentence that names it and says where to choose another ("Antigravity doesn't offer Gemini 4 Neon (thinking level: Extra high) right now: choose another model or thinking level in the Agent's settings"); the CLI's own answer stays in the run record.

### "Connecting…" no longer stays next to the message box while the connection works (#243)

- After clicking the Agent a chat already shows (or the chat opening again on the same Agent), the message box no longer keeps saying "Connecting…" while the reply streams live, and the chat gets the Agent's current state again.
- A page still waiting for its first connection no longer shows "Connection lost, reconnecting…" when another tab opens another Agent; that message is kept for real drops.

### The usage page counts every compaction (#242)

- "Compactions" on the usage page (per Agent and in the context tile) now count the compactions of Claude Code, Codex and Grok Agents too, automatic and manual (/compact), in regular conversations and tasks; before, only Pi's were counted, so the others always showed 0.
- Antigravity and local ACP agents do not report the compactions they do by themselves: an Agent that ran on one shows "(manual only)", or "(partly manual only)" when it also ran on another runtime in the period, with a tooltip; switching an Agent's runtime later does not change what an earlier period shows.
- An Agent that only compacted in a period (a /compact without a reply) is listed too. Counts for Claude Code, Codex and the ACP runtimes start with this version; earlier compactions are not filled in.

### A step's status above its conversation takes one line (#241)

- A step waiting on your answer no longer copies the question into a note above the conversation: one line says "Waiting for your answer", the start of the question, and "Go answer", which brings you to the question in the conversation.
- Any other status (blocked, session lost, waiting on something else) shows the head of its reason on one line, with the Retry and Lark buttons on the same line; "Expand" shows the full text. On a phone the line takes two rows at most.

## v0.6.1

A small release: links in a reply to files in the project's shared folders now open, the context ring next to Send is a slim progress ring with the percentage in its tooltip, and tasks with parallel Claude Code steps finish their cleanup, including ones already stuck. The Android app (`LoopNow-android.apk`) now signs in with Loop Now's production sign-in: if you are signed in you stay signed in, and the next time you sign in you keep the same account, computers and notifications. Coming from v0.6.0, choose **Download and Update** in the menu bar or the console sidebar. No database migrations.

### Reply links open files in the project's shared folders (#239)

- A file an Agent links in a reply now opens when it sits in the project context folder (the global one for a platform Agent), in one of the project's local directories, or in the task workspace a step works in, not only in the Agent's own folder. Before, such links said "Outside this folder; cannot be opened".
- A bare file name the Agent's folder does not have is also looked up in the project context folder (and, for a task step, first in its task workspace). A directory of a context folder opens that folder's page at the directory.

### The context ring is a slim progress ring (#238)

- The context ring next to Send is now a small, thin progress ring with nothing written inside: a light grey track and an arc that covers the used share, from the top and clockwise. A gap stays in the ring until the context is 100% full. The percentage is in its tooltip ("Context 3% (17k / 512k)") and in the card, which opens on hover or click as before; when the figure comes from an earlier call, the card's "Context now" row now shows the percentage too.

### Tasks with parallel steps finish their cleanup (#236)

- A task with parallel steps run by Claude Code no longer stays at "Archiving or reclaiming failed; records kept" with its folders left behind and a retry every hour: its records are archived and its copies and worktrees reclaimed. Tasks already stuck this way clean themselves up after the update.
- A step's session record that is no longer on disk no longer blocks a task's cleanup: it is archived as missing.

## v0.6.0

A new console now walks you in: it first gets an AI coding tool ready, then one sentence to the Guide sets up your first project, its Manager and a hello world task. Project Managers can create, change and delete their project's Agents, and global Agents can manage projects, each change behind a card you approve. Also new: a terminal of your computer inside Loop Now, a context ring next to Send with the speed of each model call, replies that keep everything the Agent said between its commands, a phone layout built like a chat app, updates that download only when you choose, account deletion and a demo for the mobile app, and the Android app on the website.

### Context ring next to Send, with speed and time to first output (#230, #234)

- In the message box's own row, just left of Send / Stop, a ring shows how full the context is with the percentage inside (blue, amber past 80%, red past 95%; a dashed ring with — before any figures). The same ring is in task step chats.
- Hover the ring for the details of the reply's latest model call: output tokens per second (and end to end), time to first output, the context window used and left, cache hits of the call and of the conversation, replies, calls and time, and a table of the reply's calls. Click, Enter or Space keeps the card open, Esc closes it; on a phone, tap the ring to open it as a bottom sheet.
- The figures update while the reply is written; a figure the CLI does not report shows as "—" and is never estimated.

### The website counts its visits; the console never (#233)

- loop-now.app now counts its page views with Cloudflare Web Analytics: no cookies, nothing kept in the browser, only totals. Its privacy page says what is counted.
- The console marks its pages so Cloudflare leaves them as they are: opened at your computer's loop-now.app address, it is never counted.

### Line breaks written as `<br>` in replies (#232)

- A `<br>` in a reply, a task step conversation or a Markdown file preview now starts a new line instead of showing as text, so tables that put several lines in one cell read as intended.
- Only `<br>`, `<br/>` and `<br />` count. Other HTML still shows as text, and `<br>` inside code stays as written.

### The first run hands the hello world task to the Manager cleanly (#231)

- The Guide gives the project's Manager the exact commands for the hello world task, and the Manager reports back when the task is created, done, or refused, so the first run asks only the three expected approvals and the Guide says only what has happened.
- loopctl makes the action ID of a write when it is left out and prints it, so Agents no longer run `uuidgen` or write JSON files first; a small one-step task needs no plan file.
- A task step's approval in Overview's "Needs you" opens its card on the task page; "New Agent" in the first run's next steps starts on the tool and model the Guide used; the Chinese name of the Supervised mode is the same everywhere (逐项批准).

### Replies keep everything the Agent said between its commands (#229)

- A Claude Code reply that talks between its commands now keeps every part, in order, after it ends — on reload and on the phone too. Before, only the last part was left.
- Pi's reply shows a blank line between its parts while it streams, as it does once saved, and a part that starts with an indented code block stays a code block after the reply ends.

### Delete your account in the app, a browser demo, and Sign in with Apple when it is on (#228)

- The phone app's Settings › Account has **Delete account**: after two confirmations it deletes your Loop Now account on the relay (your computers' registrations and this phone's notifications go with it), then your sign-in account. If anything fails, the account is kept and the app says so.
- **Try Loop Now without installing it**: loop-now.app/demo is the console on sample data (a computer, two Agents, a task in progress, an approval to answer) with canned replies; nothing runs. The home page has **Try it in your browser**, and the app's sign-in screen has **Look around first**.
- The app's sign-in screen offers **Sign in with Apple** next to Google and GitHub once Apple sign-in is turned on for Loop Now; until then it is not shown.

### Get started for new consoles, and Agents that manage projects and Agents (#227)

- A console with no Agents opens **Get started**: it makes sure one AI coding tool (CLI) is ready, with the commands to install or log in, then offers one sentence to send (“Set up my first project and run a hello world”; Tab fills it in). That creates a global Agent, Guide, which sets up a project with a Manager and has the Manager run a hello world task; the page it writes opens in Loop Now, followed by buttons for what to do next. Get started stays in the account menu (and in Settings on a phone) until it is done; the account menu also shows AI coding tools and Chrome extension with their state.
- Agents can manage through `loopctl`: a platform Agent creates, renames and deletes projects, sets or clears a project's Manager, and creates, changes and deletes Agents anywhere; a Manager does the same for its own project's Agents. Each change first asks you with an approval card that shows exactly what changes and who asks (on the phone too); an Agent in full mode is not asked, except for a delete, which always asks. An Agent never gives a looser permission mode than its own, and accounts, credentials and local CLI config stay yours. Answered changes stay in the conversation as one line.
- A plain single `loopctl` command run by an Agent no longer needs the CLI's own command approval; the approval card above is the one gate.

### A phone layout built like a chat app (#226)

- On a phone (and in the Loop Now phone app) the console has one top bar: ☰, the current Agent with its project and state, and ✎ for a new session. The conversation fills the screen, and a request waiting for approval is docked above the message box with big Reject / Approve buttons and an in-place reason.
- Tap the Agent's name for its menu: switch to another Agent of the project, model and approval mode, background tasks, terminal, a new session, its config, folder and inbox. The drawer (☰ or a swipe right) has the computer, a search over Agents, projects and tasks, the project tree with an "Approve" stamp on Agents waiting for you, and Tasks / Overview / Settings at the bottom.
- Tasks, a task, the overview and settings have phone layouts: a "Needs you" filter for tasks waiting for you, a task's question docked with big buttons, Approve right from the overview, and settings as a list. Tablets and desktops look the same as before.

### Updates download only when you choose "Download and Update" (#225)

- A new version of the Mac app is offered first: the menu bar icon and the console's sidebar show **Download and Update**, and nothing is downloaded until you choose it. The sidebar then shows how far the download has got, says when a download did not finish, and offers **Restart and Update** once it is done.
- **Download and Install Updates Automatically** is now off unless you turn it on; if you turn it on, new versions download in the background as before.
- A version that is already downloaded stays offered for **Restart and Update**, also when a newer one turns up or it was downloaded before Loop Now last started.

### Terminal in Loop Now (#223)

- A Terminal page runs a real shell of your own user on this computer (vim, top, tmux, colours, resize, Chinese text), from the console here or remotely from your phone or another computer. Terminals keep running when the connection drops; opening the page again shows what scrolled by.
- Off by default: turn it on in Settings › Terminal on this computer, confirmed with Touch ID or your login password. Devices paired through your Loop Now account may use it; a device paired with a code needs your permission, again confirmed on this computer. Settings shows when terminals were opened and closed, never what was typed.
- On a phone: a key row above the keyboard (Esc, Tab, Ctrl, Alt, arrows, symbols, Paste), typing that keeps every character with Gboard, and Pinyin text sent only once you pick it. In the Android app the console now stays above the keyboard.

### The Android app on the website (#222)

- The home page at loop-now.app (English and Chinese) offers the Android app (APK) beside the Mac download, in the hero, the phone section, the closing section and the footer. The link always gets the newest release's `LoopNow-android.apk`.
- The phone section now says the Android app is available and the iPhone app is on the way.
- The README (English and Chinese) has a "Phone app" section: download, install, sign in, turn on Remote access.

### A built-in Skill for project Managers (#220)

- A project's Manager now gets a built-in Skill, `loop-now-manager`, on how to plan a task: a flow designed from the task's content (with a `Flow: … — because …` first line), how to make tasks finish sooner, checks that can really fail, and a chapter for code tasks. It works in every runtime, follows the Manager role when it moves to another Agent, and updates with Loop Now. Other Agents do not get it.
- The Manager is told in its system prompt that it is the Manager and to read this Skill before it plans, creates or changes a task; the person's own instructions and the project's Prompt still come first.
- `loop-now-manager`, like `loopctl`, is a reserved name: the Skills library and an Agent's own Skills cannot use it.

## v0.5.0

The Android app now comes with every release as `LoopNow-android.apk`, signed with Loop Now's release key; a phone with the earlier test build uninstalls that once first. Agents upload files with the new `upload_file` browser tool instead of opening the macOS file window, and an Agent's screenshots and pop-ups no longer take your front tab (Chrome extension 0.3.3: reload it in `chrome://extensions` after updating). New Agent and **Settings › Runtimes** say when a CLI is installed but not logged in, with the login command to copy. The Chrome extension has Loop Now's icon, loop-now.app shows the newest release as soon as it is out, and the home page has the new introduction film. Coming from v0.4.0, the Mac app downloads this version by itself and installs it when you choose **Restart and Update** or quit. No database migrations.

### The Android app comes with every release (#217)

- Every release now has the Loop Now Android app among its files as `LoopNow-android.apk`, signed with the Loop Now release key; `https://github.com/AI-for-anyone/loop-now/releases/latest/download/LoopNow-android.apk` is always the newest. Each newer release installs over it and keeps you signed in.
- A phone with an earlier test build of the app (signed with another key) must uninstall it once before installing this one: Android refuses an update signed with a different key.

### Agents upload files without system windows, and never take your front tab (#216)

- Agents can upload files with the new `upload_file` browser tool: it puts files of this computer straight into a page's upload field. Clicking an upload button no longer opens the macOS file window over your Chrome; the Agent is told to use `upload_file`. When Loop Now asks you first, the card names each file, its size and the site it goes to.
- The tab you look at stays in front: screenshots of an Agent's tab no longer switch to it, and a tab or popup an Agent's page opens goes into the "Loop Now" group behind your tab. With no Chrome window open, Loop Now opens none; the Agent asks you to open one.
- The Chrome extension is 0.3.3. After Loop Now updates, reload Loop Now in `chrome://extensions`; with an older extension an Agent says uploading needs 0.3.3.

### Updated homepage introduction film (#215)

- Replaced the Chinese and English homepage intro videos (`intro-zh.mp4`, `intro-en.mp4`) and posters (`intro-zh.webp`, `intro-en.webp`) with the new 80-second brand film (1600×900 H.264 + AAC stereo, ~11.3 MB each, `moov` atom first for immediate streaming).

### The website shows a new release right away (#209)

- loop-now.app's home page shows the latest release within about 10 minutes of publishing it, and never an older one than the site was built with.

### New Agent says when a CLI isn't logged in (#208)

- A CLI that is installed but not logged in (including Codex on a computer where it never ran) now says so in New Agent and in Settings › Runtimes, with the login command to copy and Check again, instead of an empty model list.

### The Chrome extension has Loop Now's icon (#207)

- The Chrome extension (0.3.2) shows Loop Now's app icon, the silver loop and gold dot, instead of the "LN" placeholder; Settings › Browser and the guide call it "the Loop Now button".

### The website shows the newest release (#206)

- The version on loop-now.app's home page is the latest published release as soon as it is out, without a new build of the site.

### Task steps wait for the CLI's reply about background work; Stop all lists only the tabs left (#204)

- A task step whose background command ends now always waits for the CLI's own reply about it. Before, on a busy computer the step's turn could end just before that reply, which then came only with the step's next message.
- After Stop all in Settings › Browser, the list shows exactly the Agent tabs left in Chrome, at once. When Chrome can't confirm it (an older extension while a page keeps changing, or the extension reloaded meanwhile), Stop all says so and what to do, instead of listing tabs that are gone or were handed back.
- The Chrome extension is now 0.3.1: Settings › Browser keeps up with the Agents' tabs while a page in one of them keeps changing (for example a title that updates all the time); before, the list stopped updating until the page went quiet.

## v0.4.0

The Mac app is now signed with Loop Now's Developer ID and notarized by Apple, so a downloaded copy opens with a double-click, and it updates itself: new versions download in the background and install when you choose **Restart and Update** or the next time you quit (**Global settings › App updates**); Loop Now never restarts by itself. Coming from v0.3.9 or earlier, install this version by hand once; later versions arrive by themselves. Agents on every CLI can use your Chrome through Loop Now's own extension, which replaces Claude in Chrome for Claude Code, and you can hand a tab to an Agent; the extension finds Loop Now by itself or with a pairing code. Its Chrome Web Store listing is still waiting for Google's review: until then the store button in **Settings › Browser** opens a "not found" page, and the extension is loaded by hand under "For development". The idle server no longer gets busier as tasks pile up, Pi gets every permission mode and a working folder, Codex offers `/review`, `/goal` and `/init` in a more compact "/" menu, videos and audio play in replies, "View message" unfolds in the chat, and the sidebar keeps Overview and Tasks in place. The website moves to https://loop-now.app with a new home page, the mobile app now also builds for iPhone, and the first launch no longer asks to install `loopctl`. Two database migrations (00027, 00028).

### Going to a background task's reply shows the task, not a huge open run log (#203)

- The "reply #N" link in the background tasks panel scrolls to that reply and briefly rings the task's own chip; the reply's run log stays as you left it.
- A located reply's yellow tint fades after a few seconds (or when you scroll or click away), and the `#run-…` anchor leaves the address, so a reload no longer brings it back.
- An open run log has a "Hide run log" control at its bottom; hiding it from there keeps your place on the page.

### The Mac app updates itself (#202)

- New versions download in the background; the menu bar icon, the console's sidebar and **Global settings › App updates** then say *Version X downloaded — restart to update*. It installs when you choose **Restart and Update** or the next time you quit; Loop Now never restarts by itself. Applies to releases after v0.3.9: install the first one by hand once.
- If Agents or task steps are working, **Restart and Update** first asks in the console window how many it would interrupt. Return and Escape answer Cancel; only a click on **Restart and Update** restarts.
- **Download and Install Updates Automatically** (menu bar icon and App updates; on by default) can be turned off: you are then only told about new versions and download with **Download and Update**. Before a new version changes the database, Loop Now backs it up next to the daily backups.

### The server no longer gets busier as tasks pile up (#194)

- Loop Now's server used CPU every second for every task ever run, finished and cancelled ones included, so the more tasks you had run, the hotter the computer got while idle. Finished tasks now cost nothing.

### Chrome extension: connects by itself, or with a pairing code (#193)

- Loop Now's Chrome extension now finds Loop Now by itself: the desktop app registers a small helper with Chrome (and Edge, Brave and other Chromium browsers) on every start; a server running on its own does after `loop-server browser-host install`.
- Settings › Browser links to the extension's Chrome Web Store page and gives a one-time pairing code, with the address to enter in the extension's popup, for a Chrome that cannot find Loop Now by itself; loading the folder by hand moves under "For development".
- The website has a privacy page for the extension: it talks only to Loop Now on your computer and sends nothing anywhere else.

### Codex /goal: stop and long goals are dependable on a busy computer (#198)

- Stopping a Codex `/goal` reply always pauses the goal and shows as stopped; before, on a busy computer the reply could say stopped while the goal stayed active, and a stop while Codex was between the goal's turns showed as completed.
- A `/goal` reply follows the goal through all of Codex's turns; before, on a busy computer it could end after the first turn.

### Videos and audio play in chat replies (#197)

- A local video an Agent's reply points at now plays in the chat: an embed `![](clip.mp4)` shows a player where it is written, and a video named by a link, a path or inline code turns its file card into a player card (name, size, Open). Audio files get a compact play bar.
- Nothing plays by itself: only the first frame and the length load, and sound starts only when you press play. Each file gets one player per message, however often the reply names it.
- Videos and audio of any size play, streamed as you watch (the 20 MB preview limit stays for other files). A missing file shows the "no longer in folder" card; a file the browser can't play says so and keeps Open.

### View message opens the message right in the chat (#196)

- In an Agent's chat, "View message" on a platform stamp now unfolds the whole Inbox message right under the stamp (text, images, a question's summary) instead of leaving for the Inbox tab; "Hide" folds it again.
- The unfolded message has a small "Open in Inbox" link for whoever still wants the Inbox tab. Reading it there never marks it read.

### The website moves to loop-now.app (#192)

- The Loop Now website and guides are at https://loop-now.app; the README links there.
- The page that lists your computers for your Loop Now account is now https://loop-now.app/computers.
- The architecture guide draws its diagram instead of showing its source, readable on phones too.

### The Mac app is signed and notarized by Apple (#191)

- The Mac app and its DMG are signed with Loop Now's Developer ID and notarized by Apple: a downloaded copy opens with a double-click, with no more **System Settings › Privacy & Security › Open Anyway**. (macOS still asks once, as for any app from the internet, whether to open it.)
- The `loopctl` command line tool for macOS that comes with it is signed the same way.

### Sidebar: Overview and Tasks stay put while the project tree scrolls (#190)

- In the left sidebar, the logo, search box, Overview and Tasks now stay at the top and the account row stays at the bottom; only the project tree and the Platform Agents below it scroll. The same goes for the phone menu.
- A thin line under Tasks appears while the tree is scrolled.

### Every Agent can use Chrome, and you can hand a tab to one (#188)

- Agents on Antigravity, Grok, Pi and local ACP commands can now use your Chrome too when “Can use Chrome” is on, with the same tools, tab group and approval cards as Claude Code and Codex. Agents are told they have a browser, so a plain request (“open example.com and tell me the title”) uses it.
- From the Loop Now button in Chrome's toolbar, “Hand this tab to an Agent…” gives the current page to an Agent; it joins the “Loop Now” group and the Agent can work in it. Take it back from the popup or from Settings › Browser: the tab stays open. Stop all and the Agent closing it also give it back instead of closing it.
- Chrome's “started debugging this browser” bar now shows only while an Agent clicks, types or presses keys, and goes about 15 s after its last action.

### A new home page for the project website (#185)

- The website (ai-for-anyone.github.io/loop-now) opens on a new home page in English, with a Chinese version at /zh/: download for Mac and star on GitHub, the 80-second intro video in both languages, a prompt you paste to your coding agent so it installs Loop Now, the four main features with new console screenshots, and the open-source section.
- The docs pages are unchanged and keep their addresses.

### Pi asks before it acts (#186)

- Pi Agents now have every permission mode: **Supervised**, **Auto-accept edits**, **Auto** and **Full access**. Before, Pi ran in Full access only. Approval cards look like Claude Code's, and a reason you type when rejecting is passed to the Agent.
- **Auto** on Pi runs reads, edits in the working folder and a short list of read-only commands without asking. It always asks about risky actions: sudo, deleting or writing outside the folder, rewriting git history, piping a download into a shell, credential files, publishing and system settings. For anything else, the Agent's own model takes a quick look first (one small extra model call, counted in the reply's usage). If the model does not give a plain yes, you are asked.
- With **Use my own CLI configuration** on, the Pi extensions you installed also run, and these approvals do not bind them; the console says so next to the switch and under the mode.

### No loopctl prompt on first launch (#184)

- Loop Now no longer opens with a dialog asking to install the `loopctl` command line tool and for an administrator
  password. Install it when you want it from the menu bar icon › **Install Command Line Tool…** or **Global settings ›
  Command line tool**.

### Agents can use your Chrome through Loop Now's own extension (#183)

- Loop Now now ships its own Chrome extension. Agents on Claude Code and Codex whose “Can use Chrome” is on get browser tools: open a page, read it, find text, take screenshots, click, type, press keys, scroll and close tabs. Their tabs sit in one shared “Loop Now” tab group, and each Agent can use only the tabs it opened.
- Reading never asks. Opening a site, clicking, typing, pressing keys and closing a tab are asked about first with an approval card (Allow / Allow on this site / Reject) in every mode but full access. Screenshots show in the run record.
- New Global settings › Browser page: install steps, connection status, the Agents that can use Chrome, open tabs with their owners, Stop all, and the sites you allowed (revocable). Claude Code no longer uses the Claude in Chrome extension; Agents that had the switch on keep it and are pointed to the new extension.

### Codex commands in the "/" menu (#182)

- The "/" menu's Codex group now offers `/review`, `/goal` and `/init`, run through Codex itself: `/review` reviews your uncommitted changes (or `--base <branch>`, `--commit <sha>`, or your own instructions) and its findings appear in the chat; `/init` writes an AGENTS.md for the folder.
- `/goal <objective>` gives Codex a goal it keeps working on in turns of its own, shown as one reply until the goal is done; bare `/goal` shows it, and `pause`, `resume` and `clear` change it. Stopping the reply pauses the goal.

### Slash commands keep up with your settings (#181)

- After you turn "Use my own CLI configuration" on or off, or change the working folder or Skills, the "/" menu drops the CLI's old command list right away. A command you type straight after (such as `/greet`) runs as a command instead of being sent as a message.
- Antigravity and Grok offer `/compact` before their first reply instead of saying they don't support it; once they have listed their commands, that list decides. Compacting right after Claude Code, Antigravity or Grok restarted no longer fails with "Could not save the session record."
- Antigravity's `/goal` no longer leaves `` in the conversation.

### A compact "/" menu, and every CLI listed under "Runs on" (#180)

- The "/" command menu shows one command per line (name, what it takes, its description cut short with the full text on hover), grouped under small headers; about ten fit before the list scrolls, on a phone too. Only the CLI's own commands and Skills carry a source label, and commands you can't use right now are named in one line at the bottom with the reason.
- "Runs on" (in the message box and on an Agent's config page) no longer hides a CLI the Agent can't use as it is set up. Pi, for an Agent that asks before acting, now shows greyed with "Full access only"; picking it explains what changes and offers "Switch to Full access and use Pi". Nothing changes until you confirm, and the switch and the new runtime are saved together.

### Mobile app on iPhone (#179)

- The Loop Now mobile app now runs on iPhone too (built and checked on the iOS Simulator; TestFlight comes next): sign in, your computers, open and switch computers, settings, and sign-out that clears the computers' sessions on the phone.
- iPhone notifications go through Apple's push service: the app asks for permission after sign-in, you choose which kinds you receive, and tapping one opens the right place on the right computer.
- After you allow notifications, the prompt card now goes away even when the relay could not register the phone (Android too).

### Pi works in a folder you pick (#178)

- Pi can now work in an Agent's working folder, like the other CLIs, and "Who runs it" offers Pi for an Agent with a folder on Full access. An Agent that already has a conversation keeps it when you pick, change or clear the folder.
- On Antigravity, Grok and your own ACP commands, "Use my own CLI configuration" now shows on and locked, and says they always run with your own login and settings on this computer, instead of "has no configuration of its own to use".

## v0.3.9

Pi is no longer bundled: install it yourself like the other CLIs (Pi 1.5.1 or newer on your login shell's PATH; Settings shows the install and login commands). Loop Now no longer keeps model keys or model accounts: the stored ones are removed on upgrade, while CLI credentials are kept. Claude Code Agents can work in your own Chrome (off by default), changing an Agent's model or thinking level no longer restarts its CLI, a model a CLI briefly leaves out of its list no longer fails the run, and the "/" menu lists each CLI's own commands and Skills. Task numbers come from one counter for the whole computer, and the task lists can be filtered, sorted and paged. The console gets a sidebar tree of every project with project home pages, an account menu that shows your name, **Remote access** (formerly Phones and other devices), Platform stamps for notices in the chat, long messages folded to their first lines, diagrams on a paper card, and videos and audio that play from file links. A first Android app in `mobile/` signs in with email, Google or GitHub, opens your computers, and gets phone notifications when an Agent needs you. Six database migrations (00021–00026; 00026 removes the stored model accounts).

### Pi is installed separately, like the other CLIs (#176)

- Loop Now no longer ships Pi. It looks for `pi` on your login shell's PATH (Pi 1.5.1 or newer), and Settings shows whether it is installed, its version, and the install and login commands (`curl -fsSL https://pi.dev/install.sh | sh`, `pi auth login <provider>`).
- Pi runs with its own login, models and settings in `~/.pi`, and its model list comes from Pi itself. "Use local config" now applies to Pi too.
- Loop Now no longer keeps model keys or accounts: the model account section, project model logins and the models.json page are gone. On upgrade the stored ones are removed (the server logs how many); CLI credentials are kept. Existing Pi Agents keep their conversations with the installed Pi.

### Changing the model keeps the CLI running (#175)

- Changing an Agent's model, thinking level or speed tier no longer restarts its CLI: the next message runs on the new choice right away, in the same process, and background commands keep running. The message box no longer warns that the next message restarts the CLI for such a change.
- Claude Code, Codex, Antigravity and Pi switch in place; Grok does too, but this was not tried with a logged-in Grok. Going to a level with no thinking ("off") on Codex or Grok, and changing Pi's speed tier, still restart the CLI, as does any other setting.

### Long messages you send fold to their first lines (#174)

- A message of yours longer than 12 lines shows its first 8 lines with a fade and a "Show more (N lines)" button, in Agent chats, task step chats and the console Inbox; "Show less" folds it again and keeps your place.
- The browser's find still reaches the folded text and opens the message on a match, and copying a selection that spans a folded message copies all of it.
- A message you opened stays open while the page is open.

### The "/" menu lists each CLI's own commands and Skills (#173)

- The "/" menu has three groups: Loop Now commands, the commands of the Agent's CLI (Claude Code, Codex, Antigravity, Grok, Pi), and its Skills. Each row shows what the command takes, where it comes from (built-in, project, personal, plugin, MCP, Loop Now) and its description. The lists are read from the CLI and kept, so the menu works when no CLI is running.
- A picked or typed CLI command or Skill goes to the CLI exactly as written, and the CLI runs it. Codex Skills are written `$name`. Commands that only make sense in the CLI's own screen, or that would change what Loop Now sets for the Agent, are left out.
- `/compact` now also works on Claude Code (with token counts), and on Antigravity and Grok when they offer it.

### A model a CLI briefly leaves out of its list no longer fails the run (#171)

- When Codex, Grok or Antigravity leaves a model out of its list for a while (Codex answering without its online list, Google not offering a model for a minute), Loop Now keeps the model in its place in the model lists, and an Agent set to it still runs with its saved model and thinking level.
- When a model really isn't known, the run fails with a clear reason naming the CLI and the model ("Codex does not list gpt-6.2-astra right now; try again shortly or choose another model") instead of "Internal server error".

### Task lists you can filter, sort and page through (#172)

- Both Tasks pages now show exact counts on every status tab (no more "67+"), with a new Cancelled tab, and can be filtered by project, responsible Agent (with avatar marks) and a search over title, number (`12` or `#12`) and branch, sorted by update, creation or number either way, and paged 50 at a time; the choice lives in the URL, so refresh, back/forward and shared links keep it.
- Reasons the platform writes when a step blocks or a task stops now read as a short sentence in your language (the full text stays in the tooltip or the details); notes written by an Agent show as written.
- New console API `GET /tasks` lists tasks of every project or one with these filters, the total and counts by status; task and node objects carry `reasonCode`.

### Task numbers are unique across projects (#170)

- New tasks, in any project, take the next number of one counter for the whole computer, so the all-projects task list no longer shows the same #3 twice for new tasks.
- The counter continues after the highest number any project ever gave (deleted tasks included); existing tasks keep their numbers, and numbers are still never reused.

### Diagrams in replies are printed on a paper card (#169)

- A Mermaid diagram in a reply sits in its own card named by its kind (Flowchart, Sequence diagram, …), with box and line counts for flowcharts, and buttons to show the source in place, copy it, or enlarge it over the window (zoom with buttons, keys, wheel or pinch; drag to move).
- In the Plate skin the drawing is printed on paper: white boxes with ink borders and a hard shadow, yellow databases and notes, a dot grid behind; other kinds (sequence, state, class, ER, gantt, pie, mind map, timeline) use the same palette.
- Labels no longer break in the middle of an English word, and diagrams are drawn at their real size at 14px, never blown up to fill the column.

### Videos and audio opened from a file link play (#168)

- Clicking a video or audio file in a reply (an `.mp4`, `.mp3`, `.m4a` and the like) opens it in a new tab that plays, instead of a player stuck at 0:00. This also works in a browser that opened the file before the update, without clearing its cache.
- Web pages, SVG images and other files an Agent made still open sandboxed, so they cannot act as the console.

### Claude Code Agents can use your Chrome (#167)

- A new switch in an Agent's settings, "Can use Chrome" (next to "Use my own CLI configuration"), lets a Claude Code Agent work in your own Chrome through the Claude in Chrome extension, in a tab group of its own. It is off by default, and only Claude Code offers it.
- The Agent uses the sites you are signed in to, so it can act as you there. It needs Chrome open and the Claude in Chrome extension signed in to the same claude.ai account as Claude Code. When the extension can't be reached, the Agent says so in its reply.
- Each browser action is asked about like any other tool ("Chrome: open …", "Chrome: click on …"). In Full access, browser actions are allowed automatically too.

### The count next to Tasks includes tasks waiting for a reply (#166)

- The number next to Tasks in the sidebar now counts every task in progress (preparing, running and waiting for a reply), the same number as the project home page and the task pages. Blocked tasks stay out of it.
- Hovering it says how many are running and how many are waiting for a reply, for example "4 tasks in progress (1 running, 3 waiting for a reply)".

### Platform notices in the chat no longer look like the Agent's reply (#165)

- When an Inbox message starts a turn, wakes a sleeping Agent early, or a sleep ends on time, the chat shows a small "Platform" stamp centered between two replies, with one plain sentence such as "Message from dev woke leader early" or "Time's up: leader is back on it", and the time. Task steps show the same stamps.
- "View message" on the stamp opens the original message in the Agent's Inbox tab, already expanded.

### "Phones and other devices" is now called Remote access (#164)

- The account menu item, the settings tab and every place that points to the page now say **Remote access** (Settings › Remote access); the address of the page stays the same.
- The page explains itself in plain words: "Local remote door" is now **Port for other devices** (switch: Open this port), and "the relay" is now **the Loop Now cloud service**.
- The phone app, README and docs use the new name; links to the old docs heading still work.

### The account menu shows your name instead of an account ID (#163)

- The account row at the bottom left shows the name of your Loop Now account, or its email (partly hidden, such as `al***@example.com`) when the account has no name, or "Loop Now account" when the relay reports neither; it no longer shows an ID such as `c73ac00f…eb8d`. The opened menu shows the name with the full email under it.
- Settings › Phones and other devices shows who this computer is signed in as, and fetches the latest name and email from the relay when you open it; the computer also fetches them at sign-in and when it starts.

### Phone notifications (#162)

- A computer signed in to a Loop Now account can notify the account's phones when an Agent needs your approval, asks you a question, a task finishes or gets stuck, or a reply that took over a minute ends. Turn it on or off in Global settings › Phones and other devices › "Notify my phones".
- Only who needs you and where is sent (the Agent, project, one short line and the place to open), never conversation text, commands or file contents. Notifications go through Google's push service.
- The Android app asks for notification permission after sign-in, lets you choose which kinds you receive (Settings › Push notifications), and opens the right place on the right computer when you tap a notification, pairing first if that phone has not opened the computer yet. Signing out stops notifications.

### Chat: no stray scrollbar in the message box (#161)

- The chat message box no longer shows a grey scrollbar while its text fits. It used to appear on Retina screens and with page zoom when macOS shows scroll bars always or when a mouse is connected.
- A long draft past the box's maximum height scrolls with a thin scrollbar in the skin's colours, kept clear of the box's rounded corner.

### Phone overview layout and unified mobile app header (#160)

- On phones, the Overview page now displays each Agent as a stacked card instead of a cramped 4-column table, keeping full Agent and model names readable and preventing project tags, status pills, and process lines from overlapping; the page header, KPI dividers, usage bars, anomalies, and pending items also stack cleanly on narrow screens while leaving desktop unchanged.
- Inside the Loop Now mobile app, the app bar and the console header now read as a single chrome block without duplicate controls: the app bar keeps back, computer switcher, and reload (moving app settings off the computer screen to the computers list and switcher sheet), while the embedded console hides its duplicate computer switcher and wordmark and keeps the navigation drawer button and console settings gear.

### Settings: notice and one-click button when access from phones is off after sign-in (#157)

- In **Global settings › Phones and other devices**, signing in to a Loop Now account while **Allow access from phones** is off now shows a clear notice inside the account block explaining that this computer cannot be opened from `loop-now.app` or your phone until the switch is turned on, with a one-click **Turn on access from phones** button.
- The notice is highlighted right after sign-in completes on the page and stays visible on later visits while signed in with the switch off, without turning the switch on automatically.
- The sign-out helper text now states that signing out also turns off **Allow access from phones** and that the switch must be turned back on after signing in again.

### Sidebar tree, project home, and bottom-left account menu (#150)

- The left sidebar now shows every project and its Agents in one collapsible tree (with Platform Agents in their own group) instead of switching between projects one at a time, and top-level Overview and Tasks aggregate across all projects.
- Clicking a project's name opens its Project Home page (`/p/<name>`) with `Overview · Tasks · Folder · Settings` header tabs; clicking the chevron only expands or collapses the project, and hovering reveals quick `+` (New Agent) and `⋯` actions.
- The bottom-left scope switcher and Settings gear are replaced by an account menu with Settings (`⌘,`), Phones and other devices, Appearance, Platform management (Plugin market, Skills library, Stats, External identities), and the connection/version line.

### Mobile app: sign in with Google and GitHub (#149)

- Added "Continue with Google" and "Continue with GitHub" buttons above the email sign-in form in the Loop Now mobile app, matching loop-now.app across light and dark themes in English and Chinese.
- Uses Clerk's native browser-based OAuth flow (Chrome Custom Tabs on Android / system auth session on iOS) returning through `loopnow://sso-callback`, supporting both existing accounts and new sign-ups.
- Browser cancellation returns quietly to the sign-in screen; Clerk or invalid callback errors show a readable message without crashing.

### Android mobile app (M1): sign in, view your computers, and open their consoles (#148)

- Added the cross-platform Expo / React Native mobile app skeleton in `mobile/` (built and verified for Android first, package `app.loopnow.mobile`), signing in with a Loop Now account via email verification code.
- Lists the computers on your account with online/offline status, last-seen timestamps, pull-to-refresh, foreground refresh, and 30-second refresh while visible, plus setup instructions when no computers are connected yet.
- Opens an online computer's console inside a sandboxed WebView, reuses the saved device-session cookie on subsequent launches without re-pairing (automatically re-pairing if the host responds 401), keeps one WebView per opened computer with a header switcher and Android Back support, opens external links in the system browser, and clears all local session state and WebView cookies on sign-out.

### Average context per reply counts each model call (#147)

- The stats page's "Avg context per reply" and the "Context per reply" card now divide by the model calls actually made instead of by usage records, so Claude Code and Grok replies that make many calls no longer show millions of tokens per call. Token totals and the cost estimate are unchanged.
- Agents whose runtime does not say how many model calls a reply made (Antigravity), and usage recorded before this version, stay out of the average and show "Not reported".
- The context of a call now counts cache writes as well as cache reads.

### K/M/B token units on the Chinese Stats page (#146)

- The Chinese Stats page now formats token counts with compact `K` / `M` / `B` units (matching the English UI, e.g. `4.4B`, `2.9B`, `1M`, `558K`) across KPI cards, charts, bar-top labels, tooltips, wake spend lists, context rows, model totals, and the Agent health table, replacing large six-digit `万` figures like `439,305 万`.
- Chart and context unit labels now show plain `token` instead of `万`, and the context reopen hint uses `120K` so the page never mixes `万` with `K`/`M`/`B`.

## v0.3.8

Sign in at `https://loop-now.app` with your Loop Now account and open any of your computers without pairing; computers now have names, and the console header switches between them. A computer that is already signed in needs nothing after updating; one that was never signed in signs in once under **Global settings › Phones and other devices**. Signing out turns **Allow access from phones** off, so turn it back on after signing in again. Plugins now run only on the platform side: plugin model providers, their logins and per-Agent plugin grants are removed. Approval cards show file changes as a readable diff, task steps on Claude Code, Codex and other local CLIs take messages, a step whose CLI session was lost can be retried in a new session, and a failing task cleanup no longer fills the log. The console gets a warmer Plate sidebar, comfortable text at 100% and a two-column model picker, and the README is rewritten with an install guide an AI agent can follow. One database migration (00020, plugins on the platform side only).

### Warmer Plate sidebar, readable 100% scale, compact composer, and two-column model picker (#144)

- Classic Risograph (Plate) skin now uses a light warm-paper sidebar (`#EAE4D6`) with dark ink text instead of bright blue, keeping macOS window controls and blue project icons legible.
- Console typography and chat column width are restored to comfortable sizes at 100% zoom (`16px` replies, `15px` base text, `14.5px` sidebar rows, `960px` conversation and task step columns, aligned across file cards, approval diffs, background-task lines, stats cards, and device switcher/settings), while the chat composer is tighter and caps its height so attached images and drafts leave room to read.
- Picking a runtime and model in Agent basics, New Agent, and Writing settings now uses a two-column layout (vertical runtime list on the left, searchable models and thinking level on the right) and wraps on narrow screens, eliminating horizontal scrolling.

### Choose… in a browser keeps the folder window open (#142)

- In a browser, "Choose…" no longer closes the folder window when you click it; you can pick a folder or file there again.

### Plugins run only on the platform side (#141)

- Plugins no longer give Agents anything: no Pi extensions, Skills, MCP servers or CLIs, no model providers registered by plugins, and no per-Agent "Plugin grants". Installed plugins keep working on the platform side (events, hooks, accounts, channels, webhook and the rest); a package with only an Agent side can no longer be installed, and the install preview and the plugin page list the Agent-side fields a package declares that are ignored.
- The official dedicated-browser plugin (playwright) is removed. Subscription logins on plugin model providers are removed when the server starts; an Agent that used one now says its model is not in the catalog and asks for another model. `/pi:` commands in chat stay.

### Open your computers with your Loop Now account (#139)

- Every computer has a name, the Mac's computer name by default; change it in **Settings › Phones and other devices**.
- Sign in at `https://loop-now.app` and tap one of your computers to open its console, with no pairing link. A computer's own address offers **Sign in with Loop Now account** on its pair page; QR and link pairing still work without an account.
- The console header lists your account's other computers, with an online dot; choosing one opens it (in a new tab, or the system browser from the desktop app).

### `loop-server --help` prints usage instead of starting the server (#140)

- `loop-server --help`, `-h`, `-help` and `help` print a short usage (what the server is, the admin subcommands and the main environment variables) and exit, without touching any data.
- An argument loop-server does not know now stops with an error naming it, instead of being ignored while the server starts with the default configuration.

### "New session due" tags in "Context per reply" now align across rows (#138)

- On wide "Context per reply" cards on the Stats page, the orange "New session due" tag now occupies its own aligned column instead of shifting left or right depending on the length of the compactions text, while narrow cards keep wrapping compactions and the tag beneath the bar.

### Stats cards no longer overflow at wide or narrow widths (#135)

- Fixed the "Context per reply" card on the Stats page so the compactions count and orange "New session due" badge stay inside the card instead of overflowing onto the adjacent "Models & cost" card in English and Chinese across all window widths.
- Fixed remaining overflow and label-clipping issues across the other Stats cards ("Tool calls", "Models & cost", "Waiting for your answer", "Who burns tokens after waking", "Why replies didn't finish", "Agent health") and Stats charts (y-axis gutters and edge labels).

### Approval cards show file changes as a readable diff (#134)

- A file change waiting for approval shows the file's path and the lines removed (red) and added (green) instead of raw JSON; writing a new file shows its content.
- Codex file changes now show what they change; before, their card showed nothing.
- Other tools' input keeps its `<`, `>` and `&` as they are.

### A new README, and an install guide your AI agent can follow (#130)

- The README is rewritten from scratch: install paths first (desktop app, server bundle, or paste one prompt into Claude Code / Codex and let it install Loop Now), then what you can do with it, why Loop Now (agents on your own CLIs, tasks with worktrees and parallel steps, phone access, plugins), and the setup and technical documentation.
- New `docs/install.md`: step-by-step install instructions written for an AI coding agent (pick the right package, check it against `SHA256SUMS`, install, start, report), with the rules it must follow (ask before replacing anything or using sudo, never touch credentials or existing data).
- The Chinese README mirrors the English one section for section.

### A task step whose CLI session was lost can run again (#133)

- When a task step's CLI session is gone (its session file was removed, or the CLI no longer finds the session), the node now says so in the console ("This step's CLI session was lost") and that retrying starts a new session; the retry dialog reads "Retry in a new session".
- Retrying such a step, from the console or with `loopctl task retry`, starts it in a new session: the step's node message is sent again with a note that the earlier session was lost, and a step that started from its Agent's conversation gets the same copy of it again. The retried node is marked "New session". Before, the step failed the same way on every retry and the task could only be cancelled.

### A task whose cleanup fails no longer retries it every second (#132)

- A task whose step lost its session (the CLI no longer had it) now finishes its cleanup: the session is archived as missing and the step's copy is reclaimed. Tasks stuck at "Archiving or reclaiming failed; records kept" for this reason finish on their own after the update.
- A cleanup that fails for another reason is tried again after 1 minute, then 2, 4… at most once an hour, instead of several times a second.
- The server log shows one warning per task and reason instead of an error line on every try, so the log no longer fills up in hours.

### Message task steps that run on Claude Code, Codex and other local CLIs (#131)

- A task step whose Agent runs on a CLI with its own login on this computer (Claude Code, Codex, Grok, Antigravity, an ACP command you added) now takes messages from its node composer. Before, the composer always said the originally captured model configuration or login was not available.

## v0.3.7

Loop Now can now be reached from your phone: pair a phone with a one-time QR code, sign this computer in to a Loop Now account and let it open its own tunnel at `https://<id>.loop-now.app`, with no router setup. Task workflows can fork into steps that run at the same time and join again, each branch in its own worktree and merged at the join. Files named in replies show as cards and open in a sandboxed new tab, background tools join the quiet tool line, and the desktop app offers to install `loopctl` on first launch. One database migration (00019, paired devices and pairing codes).

### Reach Loop Now from your phone anywhere (#127)

- **Global settings › Phones and other devices** now signs this computer in to a Loop Now account (in your browser) and gets it its own address, `https://<id>.loop-now.app`. Signing out keeps the address for this computer.
- **Allow access from phones** opens a Cloudflare Tunnel from this computer, with no router setup. Loop Now uses `cloudflared` from your PATH, or downloads the right version itself and checks it. The page shows connecting / online / the reason it failed, and the tunnel comes back by itself after a crash or a restart. **Release address** gives the address up.
- The pairing QR code and link use the public address while the tunnel is online. The "Paired" notice names the device that used this code, and a used code disappears. When the computer is offline, a phone shows "cannot connect" instead of an error page.

### Parallel steps in task workflows: fork and join (#126)

- A task's flow can now fork: one step starts several branches that run at the same time, and they meet again at a join step, which starts once every branch has arrived. Tasks without forks work as before.
- In a task on a git repository, each branch works in its own worktree on its own branch; at the join, Loop Now merges the branches into the task branch, and a conflict is handed to the join step's Agent to resolve. In a task on a copied folder, each branch works in its own copy and nothing is merged back.
- The task page draws parallel branches side by side and shows every running step; a blocked branch stops only itself and is retried on its own while the others go on.

### Use Loop Now from a phone or another device (pairing) (#125)

- **Global settings › Phones and other devices** turns on a second, separate entrance for other devices (the remote door, off by default). "Add device" shows a QR code and a link: a one-time code that works for 10 minutes. The phone opens it and is signed in; only this computer can make codes.
- The same page lists paired devices (name, when paired, last seen, last address) and removes them; removing a device locks it out at once, and a device unused for 30 days must pair again. Opening Loop Now on this computer still needs no login.
- The console can be added to a phone's home screen and opens full screen. Until a tunnel reaches it (a later release), the remote door can be opened only on this computer.

### Background tool line focus and follow-up heading polish (#124)

- Returning from a task's Details view with Back inside a background tool group popover now restores keyboard focus to that task's Details button instead of dropping focus to the page body.
- Keyboard focus rings on grouped background tool buttons in the default theme now sit inside the button's padding so they stay visible without covering the `·` separators on either side, while keeping unfocused spacing unchanged.
- In the default theme, the "After background work ended…" follow-up heading now shows ended tasks in the same quiet grouped tool-line style (monospace name, muted state, red when failed, `×N` grouping, clickable popovers, and a quiet `+N` overflow button), while the Plate theme keeps its pills unchanged.

### Background tools join the quiet tool line (#123)

- In the default theme, tools that continue in the background now appear on the same quiet muted line after the reply's other tools instead of separate pills, grouped by tool name and state in start order (for example, `Agent ×3 Running in the background` with a spinner while running, muted when finished, red when failed, gray when stopped or unknown).
- Clicking a single background tool opens its details popover as before; clicking a grouped entry opens a popover listing each task (label, status, and elapsed time or duration) with per-task Details (with a Back button) and Stop actions.
- Fixed vertical misalignment between monospace tool names and status text so name, count, and state share one baseline in both the default and Plate themes; Plate keeps its individual pills unchanged apart from alignment.

### Files named in replies show as cards (#122)

- When an Agent names a file in its folder (a Markdown link, inline code, bare path, or a fenced code block holding only that path), a compact ChatGPT-style card appears right below that block with a colored kind icon, file name, kind, and size; a path-only fenced block is replaced by the card.
- Clicking a card opens the file in a sandboxed new tab (or downloads kinds the browser cannot display, such as archives). Hovering or focusing the card reveals "Show in folder" and "Open in new tab" icon actions.
- Files that have been deleted show a muted gray non-clickable card ("No longer in folder"). Images keep their thumbnails without cards, repeated references in the same reply show one card, and more than 6 cards in one place collapse behind a "N more files" button.

### Links to files in replies open the file in a new tab (#121)

- A link or path in a reply that points to a file in the Agent's folder (or the task step's folder) now opens the file in a new tab instead of replacing the console. HTML pages are shown as pages: their animations, scripts, styles and images work.
- The page is sandboxed: it cannot read the console's data or use Loop Now's API. In the desktop app it opens in the system browser.
- Paths outside the folder, and files that no longer exist, are shown as plain text with a note saying why. The folder page's file preview has an "Open in new tab" action.

### First-launch prompt and settings row for installing `loopctl` (#120)

- On first launch of the desktop app, Loop Now now prompts once to install `loopctl` for your terminal ("Install" / "Later"; macOS asks once for an administrator password, Windows adds the bundled `bin` folder to your user PATH with no password) and remembers your choice so it never nags.
- **Global settings** now includes a **Command line tool (`loopctl`)** row showing whether `loopctl` is installed, not installed, or pointing elsewhere (with the path) with one-click Install / Replace in the desktop app, or its bundle path and a copyable PATH command in a plain browser.
- After installation, both the completion dialog and the settings row explain the next step: connect `loopctl` as an external identity and open **External Identity Connection…** from the menu bar / tray for the setup command.

## v0.3.6

Each step of a new task starts from a clean conversation with a prompt of its own, so steps no longer drag in their Agent's chat history, and creating a task no longer waits for busy Agents. Replies read better: system fonts, plain bold, tool calls grouped onto one quiet line and a compact run log line; bold, italic and strikethrough next to Chinese punctuation now render. No database migrations this time.

### Task steps start from a clean conversation, with a prompt per step (#117)

- Each step of a new task starts from a clean conversation: its Agent gets its Prompt, its instruction files, its memory, the task request and the step's job, but not its regular chat history. Creating a task no longer waits for its Agents to finish their current replies.
- A Manager can write a prompt for each step (up to 32 KiB). It goes into that step's system prompt and holds on every visit. The task page shows it under "Step prompt", collapsed by default.
- A step that truly needs its Agent's chat can ask for it with `withConversation`; the task page marks such steps "With conversation". Tasks created before this change keep their old behavior.

### CJK bold, italic and strikethrough next to punctuation (#116)

- Bold, italic and strikethrough text that starts or ends with CJK punctuation followed directly by CJK characters (such as `**你：**如果` or `中文**“引号”**中文`) now renders formatted instead of showing literal `*` or `~` markers across replies, task pages, Inbox and folder previews.

### Cleaner reply typography, grouped tool calls, and compact run log line (#115)

- Agent replies in the default skin now use system UI fonts (SF Pro / PingFang SC on macOS, with Windows and Linux fallbacks), plain bold instead of gray lead-label boxes, quieter list spacing, and borderless inline code with a faint background.
- Tool calls below a reply are grouped onto a single muted line (`execute ×9 · read · edit`, with failed groups in red and running calls keeping their spinner), instead of repeating one pill per call.
- The run log toggle line uses the body font with tabular numbers and compact token counts (such as `3.1M tokens`), keeping the exact token count in the tooltip and screen-reader label; the classic Risograph (Plate) skin is unchanged.

## v0.3.5

The console has a new look: one modern layout with a centered conversation column, a command palette (⌘K / Ctrl+K), a sidebar you can collapse and resize, and compact page headers. Appearance settings switch between light, dark, following the system, and the classic Risograph colors, and the desktop window and start screen follow the choice. The desktop app has a new icon. Everything added in v0.3.3 and v0.3.4 stays. No database migrations this time.

### Refreshed console interface with light, dark, and Risograph themes (#110)

- Redesigned the console with a unified modern layout, centered conversation column, command palette (`⌘K`/`Ctrl+K`), collapsible and resizable sidebar, and compact page headers.
- Added Appearance settings to switch between the default light/dark/system theme and the classic Risograph color theme, synced with the desktop window and cold-start screen.
- Preserved all recent console features including reply images, composer-bar background tasks, compact task lists, and unified monochrome runtime marks.

## v0.3.4

Pictures show up in replies: a picture an Agent puts in its reply, or names by its path, is a thumbnail you can open. The console wastes less room: page bodies use the whole window, the Agent page header is one thin bar, the sidebar can be dragged wider and keeps each Agent on one line, the task list takes one line per task, and every runtime mark is one color in one frame. The run record says what each tool did, files up to 20 MiB can be previewed, and a task step waits for all of its CLI's background work. No database migrations this time.

### Quitting Loop Now waits for an Agent's CLI that is still being wound down (#112)

- When an Agent's CLI process had just exited by itself, or was ending because its reply was stopped, quitting the server could finish while Loop Now was still writing that process's last records into the Agent's folder. Quitting now waits for that, within its usual time limit.

### A change's notes live in its pull request description (#111)

- A pull request no longer edits CHANGELOG.md, CHANGELOG.zh-CN.md or MAIN.md's change list, and adds no `changes/` file: what it changed goes into its description, under `## English` and `## 中文` (see `.github/pull_request_template.md`; `None` / `无` when nobody using Loop Now can see the change). Pull requests waiting together in the merge queue no longer conflict over shared notes.
- When a release is cut, `scripts/release/collect-pr-notes.sh <version>` on the release branch reads the descriptions of the pull requests merged since the last release with `gh` and writes the version's section of both CHANGELOG files, newest first, each title followed by its pull request number. It checks every description before writing, lists pull requests without notes, and running it twice adds nothing twice. A pull request merged into main while a release is being prepared goes into the next release. `scripts/release/notes.sh Unreleased` previews the result.
- CI fails a pull request that changes a CHANGELOG file, adds a file under `changes/` or adds an entry to MAIN.md's change list (release branches excepted).
- The loopctl guide tells a step in a task with a git workspace to put the notes in the pull request description when the repository asks for that.

### Pictures an Agent names by path show in its reply

- When an Agent's reply names a picture in its own folder (png, jpg, gif, webp, svg), the picture is shown as a thumbnail: a Markdown image with a relative, absolute or `file://` path, and an absolute path written in code or as plain text (the text stays; the thumbnails follow the paragraph or list item, several in one row). A click opens it large; in a regular conversation the path is a link that opens the file in the Agent's Folder tab.
- This works in task node conversations too, for the task's copy of the Agent's folder, while the task runs; after the task ends and its copy is reclaimed, only the text (or the image's alt text) is shown.
- Only files inside the Agent's own folder are shown, read through the folder's content endpoint with the same checks as the Folder tab; a path outside it, a missing file or one above the preview limit stays plain text. SVG is shown as a picture and never run: a script inside it does nothing.
- The Folder tab can open a given file (`?path=`) and previews SVG files.
- The loopctl guide tells Agents to show a picture by writing a Markdown image of a file in their own folder.
- API: `GET /agents/{agentId}/folder` and `GET /tasks/{taskId}/nodes/{nodeRunId}/folder` (`FolderLocation`: `path`, `realPath`), `GET /tasks/{taskId}/nodes/{nodeRunId}/folder/content`.

### A message sent as Claude Code starts a turn of its own gets its own reply

- A message sent at the very moment Claude Code begins a turn by itself (after background work ended) could get that turn's text as its reply, and the turn was recorded empty. The message now waits for that turn and gets its own reply.

### Sidebar Agent rows stay on one line

- An Agent row in the sidebar is always one line: a long name ends with an ellipsis (the full name is in the tooltip) instead of pushing the runtime mark and the status onto a second line.
- The status is a small symbol instead of a word: a pulsing pink dot while replying, a yellow pill with a shell glyph and the count while background work runs, a moon while sleeping, a flag for the project's Manager. The words are in the tooltip and for screen readers; without motion the dot does not pulse.
- The other sidebar rows (projects, groups, the project switcher, the connection line) stay on one line too, with tooltips for cut text.

### The page body uses the whole window

- The body of every console page (an Agent's four tabs, a task, the task list, overview, settings, stats, plugins, Skills, identities, import) no longer sits on an inset sheet with a thick border, rounded corners and a drop shadow: it meets the header, the sidebar and the window edges, with a thin ink line under the header and between the sidebar and the page.
- A conversation uses the width up to the turn ruler (24 px gutters, up to 1600 px); tables and code blocks use all of it, and the message box lines up with the messages. On a 1920 px window the space left of the ruler went from about 360 px to about 37 px. The turn ruler is 40 px wide, and there is less space above the first message and above the message box.
- Task node conversations get the same width; phones keep their layout with 14 px gutters.

### The run record says what each tool did

- A tool in a reply's run record now shows what it did, on the line under its name: the command a shell tool ran on every runtime (Claude Code Bash, Codex shell, Antigravity and local ACP commands, Pi bash), the file a read, write or edit tool worked on (relative to the working folder when inside it), and the pattern or query of a search tool. Before, only Pi's commands were shown and every other tool showed just its name. Long text is one line with "…"; a click shows it all.
- Commands and searches that contain credentials stay hidden. No file contents and no other arguments are recorded.
- Commands Claude Code and Pi ran before this version show up too; Codex's and Antigravity's older commands were not recorded, so their rows stay as they were.
- API: `TimelineTool.command` is no longer limited to bash, and `TimelineTool.target` is new.

### Runtime marks: one color, one frame

- Every runtime's mark is now the same object: a rounded square in the console's ink with the product's shape inside in paper color (Claude's burst, OpenAI's knot, Grok's mark, Antigravity's arch, Pi's pixel mark). A local ACP command you added shows its initial in the same frame. v0.3.3 showed each product's full-color logo on a light tile, which did not fit the console.
- The same mark is used in "who runs it", the message box, the handoff row, the sidebar, the Agent header, Write with AI and the ACP commands, at every size.

### The Agent page header is one thin bar

- The top of an Agent page (breadcrumb, large title, runtime and model tags, address box and the four folder tabs, about 200 px) is now one bar of 48 px shared by Chat, Config, Folder and Inbox, as in ChatGPT: the runtime mark, the Agent's name, the Manager chip and the status on the left, the four tabs as small text tabs, and a "⋯" menu on the right. The conversation starts right under it.
- The "⋯" menu holds the Agent's address (with Copy), the runtime and model in words, and the way back to the project. The breadcrumb, the separate runtime badge and the model tag are gone from the header: the sidebar shows where you are, and the message box shows the runtime, model and level.
- On a phone the bar takes two short lines (name and status; tabs below, scrolling sideways). A sleeping Agent's wake time shows in a thin strip at the top of the page.

### A compact task list that names the step

- The task list shows each task on one line: number, title, then its branch or "Folder copy" on the same line, state, current step, responsible Agent and time. A long title ends in an ellipsis with the whole title in its tooltip; the title keeps its room first, and the branch or the label gives way. On a phone each task takes two short lines.
- "Current node" shows the step's title as the Manager wrote it ("检查结果", "Second pass") instead of its id; the id is in the tooltip. The task page shows step ids only in tooltips too.
- The responsible Agent column is wider, so names such as loop-now-main are no longer cut.
- API: `TaskSummary.currentStepTitle`.

### Files up to 20 MiB can be previewed

- The folder pages (an Agent's folder, the project and global context folders) preview and edit files up to 20 MiB instead of 1 MiB, images included: a 3.5 MiB or 15 MiB picture is shown, a 5 MiB text file opens and can be edited and saved. A larger file shows the notice and Download as before, with the limit in the text.
- `LOOP_NOW_TEXT_EDIT_MAX` still changes the limit; it is now checked against `LOOP_NOW_MAX_FOLDER_UPLOAD` (1 GiB by default, the limit for one file written to these folders) instead of `LOOP_NOW_MAX_UPLOAD_FILE`, so a server that sets `LOOP_NOW_MAX_FOLDER_UPLOAD` below 20 MiB must also set `LOOP_NOW_TEXT_EDIT_MAX`.
- A Markdown file that is one very long list (thousands of items) can take a long time to preview at these sizes.

### The sidebar's width can be dragged

- Drag the right edge of the sidebar to make it wider or narrower: from 200 to 420 pixels, and never more than 40% of the window. The width is remembered in this browser (and in the desktop app) and comes back after a reload; a narrower window shrinks the sidebar for the moment and gives the remembered width back when it widens again. Double-click the edge for the default width (248). With the keyboard, focus the edge and use the arrow keys (16 pixels a step), Home and End.
- At every width long Agent, project and menu names end in an ellipsis, and the marks, badges and the "+" button stay whole. On a phone the sidebar is still the drawer, without a handle.

### A task step waits for all of its CLI's background work

- A task step no longer ends, and blocks the task with "ended without submitting a result", while its CLI is still working. Antigravity: a command agy starts in a reply of its own, after an earlier command ended, is now background work of the step like the first one; the step waits for it and for agy's reply about it. For a regular Agent such a command now shows in the "Background N" mark and its end brings a follow-up reply. Claude Code: when a background task starts and ends inside Claude Code's own reply (a watcher that fails at once), the step now waits for the reply Claude Code gives about it afterwards.

### The heading above a CLI's own follow-up is one short line

- When a CLI replies by itself after background work ended, the line above that reply no longer prints the whole command (a long shell command used to fill several lines). It reads "After background work ended, Claude Code went on:" followed by the same small chips a reply shows for its tools ("Bash Finished in the background", "Bash Failed in the background"), and the time. A click on a chip shows the command, how long it ran or how it ended, and its last output.
- When several tasks ended, two chips are shown and "+N" opens the rest.

### Pictures in a reply are thumbnails you can open

- A picture an Agent puts in its reply with Markdown (`![…](url)`) is a thumbnail now, at most 240 px high and 360 px wide, instead of filling the whole column. A click (or Enter) opens it large, with a link to the original in a new tab; Escape or a click outside closes it.
- Pictures that follow each other sit side by side in a row: four 1:1 pictures fit on one line on a wide screen, two on a phone. A short caption above each picture (up to three lines, for example "2D-1: …" and a "local file" line) stays with its picture in the row; a heading or a rule starts a new row.
- A picture after a line of text starts on its own line under it, not next to the text. A picture that cannot be loaded shows its description in a small box instead of an empty frame.
- Pictures in a plugin's README still show their description only.

## v0.3.3

Tasks can work on a folder of yours: a folder in a git repository gets its own worktree and branch, and any other folder is copied and only read, so several tasks can run on one project at once and leave nothing behind. A reply cut off by a quit or crash is remembered, the bar under the message box shows background work, each runtime shows its own logo, and loopctl can set an Agent's folder, configuration, permission mode and levels.

### A reply cut off in the middle is remembered

- When Loop Now quits, crashes or is stopped while an Agent is replying, the Agent now remembers that reply the next time: what it had done, which commands it ran, and where it stopped. Before, the conversation was saved only when a reply ended, so a reply that never ended was lost; for an Agent's very first reply (an imported Agent's included) the whole conversation started over, and an imported Agent went back to the moment of import.
- Loop Now now notes the conversation as soon as the CLI has saved it, while the reply runs, and once more before it stops the CLI. This applies to Claude Code, Codex, Grok, Antigravity, local ACP commands and Pi.

### Background tasks live in the message box bar

- While a CLI's background work runs, the bar under the message box shows a shell mark with the count, right after the runner chip (as Claude Code's status line does). A click opens the list: what runs, which reply started it, for how long, Stop and Stop all. The mark is gone when nothing runs. A task step's message box has the same mark for that step's work.
- The Agent header no longer shows a background mark; the sidebar, the overview and the project's Agent list keep theirs.
- In a reply, a tool that went on in the background is a small chip like the other tools: "Bash Running in the background" with a spinner, then how it ended (finished, failed, stopped, outcome unknown). A click shows the command, how long it has run or how it ended, and its last output. The large card with a live clock is gone.

### loopctl sets an Agent's folder, configuration, mode and levels

- `loopctl agent create` and `agent update` take `--working-dir`, `--use-local-config true|false`, `--permission-mode supervised|accept_edits|auto|full`, `--thinking-level` and `--service-tier`, so an Agent can be set up completely from the command line instead of on its config page. `agent update` sends only what is given and can go back to the defaults with `--clear-working-dir`, `--clear-thinking-level` and `--clear-service-tier`.
- Values with a fixed list are checked by loopctl before anything is sent; the rest (an absolute folder, a level the model supports, a service tier only for Codex models in Pi, no working folder on Pi) is checked by the server, whose message is shown as it is.

### Each runtime shows its own logo

- Claude Code, Codex, Grok, Antigravity and the bundled Pi are shown with their products' own marks (Claude, OpenAI, Grok, Google Antigravity, Pi's pixel mark) in their own colors, instead of the drawn marks: in "who runs it", the message box, the handoff row, the sidebar, the Agent header, Write with AI and the ACP commands. A local ACP command you added keeps a neutral mark with its initial.

### Tasks with a workspace: a git worktree, or a copy of any folder

- A task can carry a workspace: the Manager names a folder on this computer when it creates the task, and every step of the task works there instead of in a copy of the Agent's own folder. A step works like the Agent's regular conversation: with "Use my CLI configuration" on, it has your settings, skills, plugins, MCP servers and logins, and on Claude Code the same memory. Every runtime can take part, the bundled Pi included. Several tasks can run on the same folder at once without touching each other or the folder itself.
- A folder inside a git repository gets a git worktree on one new branch: from the remote's default branch, fetched fresh, named `task/<number>-<title>` unless the Manager names the branch. The Agents commit, push and open the pull request themselves. When the task ends or is cancelled, the worktree is removed if nothing would be lost (no uncommitted changes, every commit merged or pushed); the local branch is deleted only when it is merged.
- Any other folder, which needs no version control at all, is copied for the task (instantly on macOS) and only read: the original is never changed and nothing is put back. Results are saved as the task's artifacts, and the copy is deleted when the task completes. Links that point outside the folder are not in the copy. The Manager can also ask for a copy of a repository it only needs to read.
- Git is used only when a working one is on this computer. Without one (on macOS: without the developer tools, and the "install developer tools" dialog is never opened), a repository is copied too, and the task page says why.
- A cancelled task whose worktree or copy holds work that would be lost keeps it; the task page says why (files with uncommitted changes, commits that exist only there, files added or changed in the copy) with a button for you to remove it.
- The task page shows the workspace (worktree: repository, branch, where it started; copy: the folder it copies, how many files); the task list shows the branch or "Folder copy".
- Loop Now only touches worktrees and copies it created, in its own data folder. It never runs `git worktree prune`, never switches branches in or cleans your checkout, never deletes a remote branch and never closes a pull request.
- The loopctl guide has a new part, "Tasks with a workspace", for Managers and the Agents in such a task: show the flow before creating the task, one Agent writes at a time, the verifier wrote none of the code, loops have limits, one pull request, ask before merging, save results as artifacts in a copy, clean up at the end.
- Tasks without a workspace are unchanged.
- API: `TaskCreateInput.workspace` (`folder`, `mode` auto / git / copy, `branch`, `baseBranch`), `TaskWorkspace` on the task (`workspace`: `mode`, `git`, `copy`, `state`, `kept`, `modeNote`), `TaskSummary.branch` and `TaskSummary.workspaceMode`, `POST /tasks/{taskId}/workspace/remove`, error code `task_workspace_not_kept`.


## v0.3.2

Import your Claude Code and Codex conversations and continue them in Loop Now, and give every Agent a permission mode as in T3 Code (Supervised, Auto-accept edits, Auto or Full access; Full access stays the default). Work a CLI moves to the background stays visible and can be stopped. Antigravity, Grok and local ACP commands now count their tokens, and "Choose…" also works when the console is opened in a browser on the Mac. Upgrading runs migrations 16, 17 and 18 once.

### Import your Claude Code and Codex conversations

- A new Import page lists the Claude Code and Codex conversations on this computer, grouped by folder (git repositories by remote, worktrees under their main checkout), with the ones worth importing pre-checked. Each folder becomes a project, each conversation an Agent that continues it. It opens by itself on a fresh install with no Agents, and from Settings, the empty overview and a project's local folders.
- The original conversation is never changed: the Agent continues from a copy taken at import, cut at the last finished turn. Its chat shows the imported history (the first prompt and the newest messages, 200 in all, without tool activity) under "Imported history".
- An imported Agent works in the conversation's own folder and like the terminal: your own CLI configuration (for Claude Code: settings, CLAUDE.md, skills, plugins, MCP servers, all tools, auto memory) and your own logins. Both can be turned on for any Agent on its config page ("Work folder" and "Use my CLI configuration").
- Loop Now's own conversations, temporary and scratch folders are not offered; conversations already in Loop Now link to their Agent.

### Permission modes

- Every Agent has a permission mode, as in T3 Code: Supervised, Auto-accept edits, Auto or Full access. Choose it in the message box (under who runs it), on the config page, and the default for new Agents in Settings. The default is Full access, so nothing changes until you choose otherwise.
- A request to approve appears in the reply that asked, with Approve, Reject and a reason; also in the Inbox and as a desktop notification, since Agents also run when nobody is watching. Stop rejects pending requests. Claude Code receives the reason.
- Claude Code and Codex ask for every action their mode does not allow. Grok, Antigravity and local ACP commands decide by their own permission rules and settings, so some commands run without asking; the page says so. Pi has Full access only.
- A step of a multi-step task uses its Agent's mode as it was when the task started, and shows its requests in the step's chat.
- API: `POST /conversation-scans`, `POST /conversation-imports`, Agent `workingDirectory` / `useLocalConfig` / `permissionMode` / `importedFrom`, `/permission-settings`, permission requests with answer endpoints and events, `RuntimeCapabilities.permissionModes` / `permissionAsksByOwnRules`. Migrations 17 and 18.

### Background tasks you can see and stop

- When Claude Code, Codex, Grok or Antigravity moves a command (or a sub-agent) to the background, the reply ends as the CLI ends it, and the work stays visible: a "Background N" mark next to the Agent's state opens the list (what runs, which reply started it, for how long) with Stop and Stop all; idle Agents with running work are marked in the sidebar, the overview and the project's Agents.
- The tool card in the reply that started it shows "running in the background", then how it ended: status, exit code, duration, why it was stopped, and the last part of its output.
- When Claude Code, Grok or Antigravity replies by itself after a background task ends, that reply appears as a reply of its own, headed by the task it followed; its tokens count as yours in Stats. Codex does not reply by itself.
- Antigravity no longer keeps a reply open until its background commands finish.
- An Agent with running background work is not stopped for being idle. Background tasks end when the session is reset, the runtime is switched, the Agent is deleted, Loop Now quits, or a setting that restarts the CLI takes effect (the message box says so first); each is recorded with its reason. On Grok and Antigravity, stopping a reply also ends its background tasks, and Stop says so first. After a crash, tasks that were running are marked "outcome unknown".
- A step of a multi-step task still waits for its background tasks and the CLI's follow-up (30 minutes of silence at most, `LOOP_NOW_ACP_BACKGROUND_WAIT`, now for every runtime); the step shows them and they can be stopped one by one.
- API: `BackgroundTask`, `AgentStatus.backgroundTasks`, `Run.backgroundTasks`, run origin `background`, stop endpoints for Agents and task nodes, events `background_tasks.updated` and `task.node.background_tasks.updated`. Codex is now started with its experimental API, for `thread/backgroundTerminals/terminate`.
- Upgrade: migration 16 adds the `background_tasks` table and rebuilds `runs` once.

### Token usage for Antigravity, Grok and local ACP commands

- Replies from Antigravity, Grok and your own ACP commands now count their tokens in Usage and Stats, as Claude Code and Codex already do: input, output, cache reads and writes, and reasoning, as the CLI itself reports them at the end of each reply. Nothing else is read: no login files and no service APIs.
- Not counted: the follow-up Antigravity writes by itself after its background commands finish (it reports no token counts for it), and a Grok reply that was stopped.

### Choose a folder or a program in the browser too

- When the console is opened in a browser on the Mac where Loop Now runs, path fields have the same "Choose…" button as the desktop app: Loop Now opens the Mac's own dialog, and the full path is filled in. It works for an Agent's or a project's local folders, a plugin installed from a local folder, and the command of a local ACP command (an `.app` fills in the program inside it).
- The dialog shows above the browser, but macOS gives it the keyboard only after a click on it; the field says so while it waits. Closing the form closes the dialog.
- Not offered when Loop Now runs without a logged-in desktop session (over SSH, as a system service) or on Windows and Linux for now; the path can still be typed. The desktop app is unchanged.
- API: `POST /path-picks` and `Context.pathPicker`; new error codes `path_picker_unavailable` and `path_picker_busy`.

## v0.3.1

Write with AI: every Prompt has a button that drafts it for you with a CLI already on this computer (Claude Code, Codex, Antigravity or Grok, using its own login). Settings says which one writes; by default the first one that is ready, with a small, quick model. No Agent is created and nothing is saved until you save.

### Write with AI

- Every Prompt has a "Write with AI" button: the Prompt of a new Agent, an Agent's Prompt on its config page, and a project's Prompt. Say in a line what the Agent (or the project) should do; the draft replaces the text in the box, Undo brings the old text back, and nothing is saved until you save as before. With text already in the box, the request may be left empty to have it improved.
- Settings has a new section, "Writing with AI", that says who writes. Automatic, the default, takes the first CLI on this computer that is ready (Claude Code, Codex, Antigravity, Grok, then your own ACP commands) and a small, quick model of it. You can choose one instead; when it is not ready, the draft says who wrote it instead.
- Each draft runs that CLI once with its own login on this computer, in an empty temporary folder, without tools, plugins or MCP servers, and leaves nothing in the CLI's history. No Agent is created. The bundled Pi does not write: its keys belong to a project or an Agent.
- API: `GET`/`PUT /text-generation-settings` and `POST /prompt-drafts`; new error codes `text_generation_unavailable` and `text_generation_failed`.

## v0.3.0

Antigravity works as it should: commands that printed output no longer stay "in progress" (the same fix covers Grok and local ACP commands), a reply waits for the commands Antigravity runs in the background and shows what it says about them afterwards, and its models have thinking levels. In the desktop app, path fields have a "Choose…" button that opens the system's dialog.

### Antigravity: finished commands show as finished, and its background commands are waited for

- A tool that ended with output, such as any command that printed something, stayed "in progress" forever: its end message carries its output as a list, and the whole message was dropped. This affected Antigravity, Grok and local ACP commands. The end is now recorded.
- Antigravity moves a command that runs longer than its wait to the background and ends its reply; when the command finishes, it reports the result by itself. The reply now stays open until those commands have finished and Antigravity's own follow-up has come, and the follow-up appears in the same reply. If nothing comes from Antigravity for 30 minutes (`LOOP_NOW_ACP_BACKGROUND_WAIT`), the reply ends there and the run record says why. Stop ends it at once and stops the background commands; messages sent meanwhile are queued as usual.
- A tool that never reported how it ended shows "No result" once the reply is over, instead of "in progress". Older records show the same.
- API: `ToolState` gains `no_result`; new run record entry `background_wait_timeout`.
- Upgrade: the events database's tool table is rebuilt once (about 5 seconds for 2.5 million rows; the file keeps the freed space for later writes).
- Downgrade: older versions show `no_result` tools without a state in the chat and as still running in task records, and do not show the new run record entry.

### Antigravity models have thinking levels

- Antigravity lists every thinking level as a model of its own (Gemini 4 Neon (Low), Gemini 4 Neon (Medium) and so on). These are now one model with its levels to choose, as for the other runtimes; the default is medium where it is listed. Models without levels, such as Orchestrator, are unchanged.
- Agents saved with a per-level model keep it: when Antigravity's models are first read, they move to the model and that level. Task instances keep the model they started with.

### Choose a folder or a program in the desktop app

- In the desktop app, path fields have a "Choose…" button that opens the system's dialog: an Agent's or a project's local folders, a plugin installed from a local folder, and the command of a local ACP command. Choosing an `.app` fills in the program inside it, and hidden folders such as `~/.local/bin` are shown. The path can still be typed.
- In a browser the fields are unchanged: a web page cannot learn a folder's full path.

## v0.2.7

Besides Pi and Claude Code, Agents can now run on Codex, Grok, Antigravity or any ACP command you add, all with your own login on this computer; you pick who runs an Agent from the message box before any message, and the conversation carries over. All console tabs share one live connection, so several open tabs no longer freeze the browser. The console redesign reaches task details, plugin details and dialogs; platform Agents can use model providers from plugins; logs and error messages are in English.

### Pick who runs an Agent, and change it at any message

- Creating an Agent now starts with "Who runs it": the CLIs found on this computer come first, with their state (ready, not installed, not logged in), and the bundled Pi comes last with its model providers, those you can use now on top. A runtime that is not ready shows the command to install it or log in. Models are searchable, across all of Pi's providers too.
- The same picker is on the Agent's config page and in the message box. The message box shows who runs the Agent now; choosing there saves at once and applies from the next message, also while the Agent is replying. The choice stays until you change it, and messages nobody types (from other Agents, wake-ups) use it too.
- Changing the runtime no longer starts the conversation over. The new runtime gets the saved conversation with your next message: all of it when it is short, otherwise your first request, the most recent messages and a one-line summary of tool use per turn, up to a budget (16,000 tokens by default, `LOOP_NOW_CONTEXT_HANDOFF_TOKENS`). Reasoning, tool state and images are not carried. The conversation shows where it happened and how many messages went along; a change of model alone shows a small divider.
- Changing the runtime and straight back, before a message reached the new one, simply continues the earlier session. `/new` still starts clean.
- Pending sleeps are no longer cancelled by a change of runtime; the wake-up goes to the new one.
- An Agent can read its own saved conversation with `loopctl conversation`.
- API: `Run.selection` and `Run.contextHandoff`, a `context_handoff` timeline entry, `usable` and `?include=models` on `GET /model-providers`, `setup` on runtime definitions, `GET /conversation` in the Agent API. Changing the runtime during a reply no longer returns 409.
- Downgrading: an older version runs on the new database but does not know a handoff that is still pending; it starts the conversation over on a change of runtime, as before.

### Agents can run on Codex

- A new runtime: the Codex CLI installed on your computer, with your own `codex login`. The platform neither reads nor stores the login. It appears in "Who runs it" as Codex, with the models your account can use (read from Codex itself, again every 10 minutes and when you choose "Check again").
- It needs Codex 0.167.0 or later; an older one shows "Too old" with the command to update.
- The Agent's conversations are kept by Codex in your own Codex history (`~/.codex`); deleting the Agent archives them there, it does not delete them.
- Codex loads your own Codex settings (your MCP servers, your skills in `~/.codex`) together with your login. The Agent runs with its own home directory, so `gh`, `git` and other commands do not use your logins unless "Use local logins" is on.
- It runs commands without asking first, like the other runtimes. Skills, plugin MCP tools, `/compact`, tasks and changing runtime in the middle of a conversation work. Not offered yet: the `ultra` thinking level, the fast service tier, `/export` and `/resume`.
- When Codex says it is logged in but the login was revoked, the status still shows "logged in"; the first message then fails and says to run `codex login`.
- Console: errors name the runtime that failed instead of always saying Claude Code; "session file missing" is now "session not found"; each local CLI has its own mark in the sidebar.
- API: `AgentRuntime` gains `codex`, the provider is `codex-cli`; `minVersion` on runtime definitions; `version_unsupported` as a reason a runtime is unavailable.

### Agents can run on Grok, Antigravity, and any ACP command you add

- Two more runtimes that use CLIs installed on your computer and your own logins there: Grok (`grok agent stdio`) and Antigravity (`agy acp`). Both speak the Agent Client Protocol (ACP). The platform neither reads nor stores their logins. They appear in "Who runs it" with the models each CLI lists.
- You can add any other program that speaks ACP in Settings → Agent runtimes → "ACP commands you added": a name, the command, its arguments and environment variables. It runs on this computer as the server's user, so add only programs you trust. Saved variable values are never shown again. A command cannot be deleted while Agents use it; the page lists them.
- Limits of these runtimes: they report no token usage (a turn says "no usage data"); their conversations stay in the CLI's own history and are not removed when an Agent is deleted, because the protocol has no way to do it; `/compact`, `/export` and `/resume` are not available; tasks start from a selection of the regular conversation instead of a copy of the session. Antigravity's model names include the thinking level, so there is none to choose. A command you add has one model, "Default model", and takes no images.
- When a session can no longer be found (its file was deleted, or the CLI lost it), the next message now starts a new session with the saved conversation, and the conversation shows a line saying so. Before, the Agent stopped until you confirmed starting over. This applies to Pi, Claude Code and Codex as well; the red "session lost" notice and its confirmation are gone.
- A turn records which runtime it was meant for from the moment it is sent, so a turn that fails before starting names the right one; the overview's problem list and task turns name it too.
- A process that exits because you stopped a turn is no longer recorded as an unexpected exit.
- The message box does not accept images for a model that takes none.
- API: `AgentRuntime` is now a plain string (`grok`, `antigravity`, and `acp-<id>` for a command you added); `/acp-commands`; `Run.usageReported`; a `reason` on handoffs (`runtime_changed`, `session_lost`, `task_start`); `runtime` on problems and task messages; error code `runtime_in_use`.

### Several console tabs no longer freeze the browser

- A browser allows six connections to one address, and every console tab kept two open for live updates. With three tabs open nothing else could load, not even a reload. All tabs of one browser now share their live connections through one shared worker, so opening more tabs of the same pages costs no more connections.
- All live updates of all tabs now travel over one connection, whatever the tabs show: the inbox, the overview, any number of Agents and tasks.
- Nothing changes in what a tab shows. Where the browser has no shared workers, each tab uses one connection of its own.
- API: `GET /events` carries any set of the existing event streams on one connection; the five separate stream endpoints stay.

### Console redesign (step 5)

- The task details move onto the sheet, and the task status becomes a stamp (red when blocked). The flow diagram is no longer a canvas you can drag and zoom; it is now a vertical ruler in the stub on the right of the sheet: one cell per node, a yellow dot on the node the task has reached, and a marker and arrow that follow the node you are viewing; a rework loop shows how many times it has been used (for example "used 2/3"). In narrow windows the flow ruler is replaced by a row of step labels.
- Task conversation: multiple visits to the same node are separated by cut lines, and from a cut line you can open the node materials for that visit; the node materials show the visit you are viewing first, with the others collapsed. The input area matches the Agent chat page (pill-shaped input box, pink round send button). "Switch Lark account and continue QA" is now a button next to "Retry current node" and expands only when clicked; it expands automatically when an account switch is in progress or has failed.
- Plugin details: the overview is split into numbered sections (What it contains, Enabled in projects, Recent activity, About); events, deliveries and logs are combined in the overview into the three numbers of "Recent activity" (counting only what has been loaded, with a "+" when not everything is loaded); the stub on the right holds the contents ruler, the current version and the update status. The Config, Accounts, Events, Deliveries and Logs tabs move onto the same sheet, with their content unchanged.
- All dialogs now share one form, a small sheet: an index tab on the top edge names the category (yellow for creating something, red for dangerous actions, blue for everything else), a yellow round close button sits in the top right corner, a dashed line runs above the button area, and the primary button is pink.
- Confirmation dialogs for dangerous actions have a red shadow and a red confirm button; actions that delete something for good carry an "Irreversible" stamp, while those that can be added back (removing a local directory, removing a CLI that has no credentials entered) do not.
- Issue-token dialog: the token sits in a dashed box, the copy button is yellow, and the reminder that the token is shown only this once is a yellow sticky note.
- Drawers (creating and viewing details in the Skills library, model examples): the header has halftone dots, and the button bar at the bottom is light yellow.

### Platform Agents can also use model providers from plugins

- Agents that do not belong to any project can now also use model providers that come from plugins (such as pi-grok-cli). Grant the plugin to the Agent under "Plugin grants" in the Agent config, and its provider can be chosen as the model provider; without the grant, the picker explains why. It still cannot be chosen directly when creating an Agent; create the Agent, grant the plugin, then change it.
- The subscription login belongs to the Agent: log in, log in again or cancel under this Agent's "Model account credential", with the same process as logging in within a project (browser authorization, device code, and answering on the page when the extension asks you to choose or paste an authorization code). Each platform Agent logs in once on its own and does not share project accounts.
- The other rules are the same as for project Agents: the login state is saved and refreshed by the extension itself and is not stored in the database; with "Use local logins" on, the extension's own login on this computer is used, and the page tells you whether this computer has that login; uninstalling the plugin keeps the login by default and clears it as well when "Also delete the data folder" is checked.
- API: `POST /agents/{agentId}/model-auth/operations` accepts plugin providers; `ModelAuthOperation` gains `deviceCode` and `prompt`; new `POST /agents/{agentId}/model-auth/operations/{operationId}/input`; `ModelAuthState` gains an optional `localLogin`; `platform_agent` is removed from the unavailability reasons of `GET /model-providers`.

### Logs are now in English

- Server logs, the desktop app's `shell.log` and the plugin host's logs are now in English, so that contributors who do not read Chinese can troubleshoot. Log field names and UI copy are unchanged.
- All comments in the code are now in English (no effect on use).
- The descriptions in the API definitions (`api/openapi.yaml`, `api/agent-openapi.yaml`) are now in English; paths, fields, enums and validation rules are all unchanged.

### Error messages are now in English

- Error messages returned by the server, loopctl and the other command-line programs are now in English, for users and contributors who do not read Chinese. Error codes, HTTP statuses and field names are all unchanged.
- The Chinese UI still shows a Chinese explanation for each error code; details that carry specifics (such as which field, by how much a limit was exceeded, or why a run failed) are appended in the original English. The English UI now shows these details too. Validation hints next to form inputs are in English for now.
- Places that only turn an error code into a sentence (the failure explanation of a task turn, model login, Lark switch receipts) show only the UI's own copy and no longer append the server's sentence as well.
- In the inbox, "Platform", "Console", "Deleted Agent" and "Deleted identity" are now shown by the UI in its own language.
- Added a batch of status explanations that used to appear as raw English codes or not at all: why a task message was not run, why a Lark login failed and why a participant is unavailable, why a connection test is not supported, credential template statuses, and so on.
- Fix: the `cli_auth_in_progress` and `credential_selection_mode_conflict` errors used to be treated as unknown errors, showing the server's original text instead of the UI's copy.
- Chinese explanations saved in existing data are unchanged and are shown as they are.
- API: when a request's method and path match no endpoint, the 404 `not_found` carries `details.reason = "unknown_endpoint"` (new `NotFoundDetails`); it is absent when a resource does not exist.
- Desktop app: the messages for an invalid configuration file and for a failed loopctl installation follow the system language.
- The plugin host's and SDK's errors, validation results and logs are now in English; `api/plugin-host-protocol.md` is now in English.
- Prompt given to Agents: with "Use local logins" on, the text for a platform Agent no longer speaks of "the subscription account configured in the project".

### Labels follow the UI language

- The field labels of the CLI credential templates (gh, gcloud, mysql, psql, lark-cli) and the form text of the official plugins (hello, webhook, playwright) now come in English and Chinese: the English UI shows English and the Chinese UI shows Chinese. Until now they were Chinese only.
- Plugin manifests can give a `LocalizedText` (a string, or an object keyed by `en-US` and `zh-CN`) for channel, action and account-kind labels, and for `title` and `description` at any level of `configSchema` and of account and action fields, including the titles of `oneOf` options. A plain string is treated as English and shown in every language, so existing manifests keep working.
- API: `CliTemplateField.label`, `PluginAccountKind.label`, `PluginAction.label` and `PluginComponents.channels[].label` are now `LocalizedText`.
- An official plugin that is already installed keeps the labels stored at installation until it is reinstalled or updated.
- An account kind with `"label": null` is now rejected, like a null `displayName`.
- Downgrading: once a manifest or template with two-language labels is stored, an older version cannot read it.

### Fixes

- A platform Agent that had a model key and was switched to Claude Code failed every run with "credentials unavailable", and the key could not be removed from its page. An Agent on Claude Code now ignores the model key; the key stays stored and is used again if the Agent is switched back to its provider.

### Groundwork for more Agent runtimes

- Nothing changes in use: Agents on Pi and on Claude Code start, reply, stop, join tasks and are deleted as before, and every text in the console is the same.
- Inside, each runtime is now one entry in a registry (its name, the model providers it runs, what it can do) plus one driver, and the console decides what to show from those capabilities instead of asking which runtime it is. This is the preparation for running Agents on other CLIs installed on your computer.
- API: new `GET /runtime-definitions` returns each runtime's name, model providers and capabilities without checking this computer (`GET /runtimes` still reports whether a runtime is installed and logged in). In run timelines, the startup phases and the process entries now always say which runtime they belong to; older records get it when read.
- For contributors: a runtime id may be compared only in the registry and the driver files (Go) and in `web/src/lib/runtime.ts` (console); CI checks both.

### Documentation

- The changelog is now written in English first, with the Chinese version in `CHANGELOG.zh-CN.md`; GitHub Release notes show the English section followed by the Chinese one. `AGENTS.md` is English with `AGENTS.zh-CN.md` beside it, and `MAIN.md` is English.

## v0.2.6

The console redesign continues: the Agent's Config, Folder and Inbox tabs, the project's overview, tasks and settings, and the five global pages are all on the sheet now; the conversation takes up more room in wide windows; tasks have a per-project number (#12); and a fix for a message sent right after a reply ends being treated as if the Agent were busy.

### Console redesign (step 2)

- The Agent's "Config", "Folder" and "Inbox" tabs are now on the sheet too, in the same style as the chat page.
- The config page is split into numbered sections (01 Basics, 02 Prompt, ...), with a contents ruler in the stub on the right where the current section is marked with yellow highlighter; the note at the top about when changes take effect is now a yellow sticky note; the thinking level is now a segmented button (in the new-Agent dialog too). Input boxes across the whole console now have a thick outline.
- Folder page: the toolbar sits at the top of the sheet, "No AGENTS.md yet" is a prominent card, the file list shows sizes and times in monospace, and the stub shows the number of folders, the number of files and the total size (with a "+" after the number while reading is not finished). The project folder page uses the same style.
- Inbox page: unread is a tilted stamp, read is a small label with the time it was read, and the stub shows the unread count and the total.
- Scrollbars inside the sheet are now thin and navy.

### Wider chat page

- The conversation takes up more room in wide windows: the maximum width of reply text grows from 760px to 1100px, and code blocks, tables and images widen with it; in an Agent conversation, the messages you send can take up to 88% of the conversation column.
- The Agent page header is shorter: the title is smaller, and the identity, runtime, status, model and address are merged into one line to the right of the title; this is the same on all four tabs.
- The turn-number column on the left is narrower, and the space above and below the input area is tighter.
- Narrow windows (when the sidebar is collapsed) are unchanged.

### Console redesign (step 3)

- The project's overview, task list and project settings are now on the sheet too; project pages and global pages share one compact header row: breadcrumb and large title, with the description and live status next to the title.
- Overview: Run status, Usage, and Issues and failures are numbered sections 01-03; status cards have a thick outline and large numbers; usage bars are filled with halftone dots (blue for input, pink for output), and the row with the highest usage gets a yellow "Most" mark; the time range and grouping are now segmented buttons. Messages under "Needs you" are still at the very top.
- Task list: the status filter (All, In progress, Blocked, Completed) becomes index tabs along the top edge of the sheet, each with a count; each task is one row showing its status, current node, responsible Agent and update time, and blocked is a tilted red stamp; the stub shows three large numbers for in progress, blocked and completed. The filter applies only to tasks that have been loaded; All and Completed show a "+" after the number when not everything is loaded.
- Project settings: the eight parts are numbered sections 01-08, with a contents ruler in the stub on the right.
- Sidebar: the selected Agent's name is no longer truncated (its badges wrap to a second line when they do not fit); in short windows the sidebar's scrollbar is now a thin white bar on blue.

### Console redesign (step 4)

- The five global pages (Global settings, External identities, Plugin market, Skills library and Stats) are now on the sheet too, with the same compact header as the project pages.
- Global settings: the seven parts are numbered sections, with a contents ruler in the stub on the right; what can be changed is written on a yellow sticky note at the top; the language is now a segmented button. Switches are yellow when on, consistently across the console.
- External identities: the list and the details are on the same sheet, and the selected identity is a yellow block; the token risk warning is now a yellow sticky note; the token table lies directly on the sheet, and "Revoke" is red.
- Plugin market: Installed, Official market and Other markets become index tabs along the top edge of the sheet; plugin cards have a halftone band at the top that rotates through blue, pink and yellow; the "Official" mark is now a small dark pill, consistently across the console.
- Skills library: template cards are no longer tilted, the empty state has been redrawn, and "Create online" is the only pink button.
- Stats: key metrics are cards with large numbers, and the shadow color tells them apart (pink for failed and interrupted, yellow for waiting for your answer, blue for total tokens); each chart is a numbered section, and no chart or number has been removed.

### Task numbers

- Every task now has a number within its project, shown as #12: the task list has a new first column, "No.", and the number also appears before the title in the task details.
- Numbers start at 1 in each project, are assigned when a task is created and never change afterwards; when a task is deleted, its number is not reused for another task. On upgrade, existing tasks are numbered in creation order.
- Task objects in the API gain a `number` field (in both the console API and the Agent API).

### Fixes

- A message sent right after an Agent's reply ended (or right after `/compact` returned) was occasionally treated as if the Agent were still busy and was queued for nothing; a session command sent at that moment failed outright with "The Agent isn't idle". The end of a reply is now announced only once the Agent is really free (PR #54).
- API: `AgentBusyDetails.currentRunId` is null when no run is in progress or queued, instead of an all-zero ID.

## v0.2.5

The console redesign begins (step 1: the shell and the Agent's chat page), and the chat page gets a new ruler with turn numbers; built-in commands in the chat box manage the session; and a fix for an Agent occasionally showing "Replying" forever.

### Console redesign (step 1)

- The console starts moving to a new design. The style is still risograph, with the same colors and fonts; this step changes the shell and the Agent's chat page.
- The main part of the page sits on a "sheet": a white surface, a navy outline and a solid blue shadow, on a background with a little paper grain. The Agent's "Chat", "Config", "Folder" and "Inbox" are now index tabs attached to the top edge of the sheet.
- The header title is larger, and the top right corner gains a decoration of overprinted blue, pink and yellow; the model and address are merged into one line, and copying the address is now an icon button.
- The chat page's ruler has been redesigned as an actual ruler, placed in the "stub" on the right of the sheet: one tick per turn, a long tick with a number every 5 turns, and the total number of turns at the bottom; the position you are viewing is marked with a stroke of yellow highlighter. It also replaces the scrollbar; scrolling with the wheel, trackpad and keyboard is unchanged. Hovering for a preview and clicking to jump work as before.
- Each turn shows its number on the left. Numbering is continuous across the whole conversation and does not restart when the session is reopened; when you scroll up and earlier messages load, the existing numbers do not change.
- The input area is merged into the bottom of the sheet, and the send button is a pink round stamp; the key hints move to a line below the input box.
- The "Session switched" divider is now a cut line with scissors; the "Run log" is a receipt in segments; bold words at the start of list items in replies are shown as small yellow labels.
- The sidebar's project cards and selected row now share the same outline and shadow, and the empty area gains a patch of halftone dots.

### Session commands in the chat

- Built-in commands in the Agent's chat box manage the session (contributed by external contributor airob0t, PR #25): `/session` shows the current session, model and process state; `/new` starts a new session and keeps the page history; `/compact [instructions]` compacts the context; `/reload` stops the current process, and the next message reloads it; `/copy` copies the latest reply that has content; `/export [html|jsonl]` exports the session; `/resume [session-id]` lists and resumes older sessions that were kept, switching only the model context without rolling back files or config. These commands are not available in task node conversations.
- Typing "/" lists the commands; those that cannot be used right now are listed separately in a "Not available now" group, each with its reason. Selecting a command only fills it into the input box and does not run it; `/new` and resuming a session ask for confirmation first.
- Agents running on Claude Code support `/session`, `/new`, `/reload` and `/copy`; `/compact`, `/export` and `/resume` need a Pi session and report right away that they are not supported.
- When there is too little content to compact or the session was just compacted, the command says that there is no need to compact, and this does not count as a failure; the compaction result is recorded on that run and is still visible after refreshing the page. Tokens used by compaction are counted under "Your messages" in Stats.
- HTML export uses Pi's own exporter and no longer starts the Agent for it; the exported page contains only the conversation, without the system prompt or tool definitions.
- When the browser does not allow writing to the clipboard (for example when the console is opened at an http LAN address), `/copy` puts the content in a read-only box, where you can click "Copy" again or select the text and copy it by hand.
- In "Issues and failures" on the overview, a failed manual compaction is labeled "Compaction failed"; clicking "View compaction" shows a note card on the chat page at the place where it happened, with the run log for it.
- After an Agent is switched from Pi to Claude Code, the command menu no longer lists the Pi commands left over from before.

### Fixes

- An Agent would occasionally keep showing "Replying" after its reply had ended: messages sent to it were rejected or stayed in the queue, and only restarting Loop Now fixed it. The cause was that background reconciliation put the busy mark back on a reply that had just ended, and nothing removed it afterwards; now it checks once more after restoring the mark, removes it immediately if the reply has already ended, and goes on to handle the queued messages.

## v0.2.4

The Agent chat page gains a message ruler: see at a glance how many turns the conversation has and where you are, and click to jump to a turn.

### Console

- A ruler now runs along the right of the message list on the Agent chat page: each tick is one turn of the conversation, and the ticks for the turns visible on screen are darker. Hovering over a tick, or moving to it with the keyboard, shows the beginning of the message you sent in that turn; clicking jumps to that turn. With many turns the ticks first get denser, and with even more the ruler scrolls on its own and follows the current position. It covers only the turns that have been loaded, and ticks are added as you scroll up and earlier messages load. It is hidden when there are fewer than two turns or the window is narrow (left sidebar collapsed).

## v0.2.3

Agents can run on the Claude Code installed on this computer; plugins can bring model providers and subscription logins, the first being the community extension pi-grok-cli; and the fixed text the platform gives to models is now in English.

### Agents can run on the local Claude Code

- Besides the bundled Pi, an Agent can now be run by the Claude Code installed on this computer. Choose "Claude Code" as the Agent's model provider; the models are fable, opus, sonnet and haiku (each follows Claude Code to the latest model of its family), and the thinking level goes from low to max. Both Agents in a project and Agents that belong to no project are supported.
- It uses your own Claude Code login on this computer: Loop Now only starts the unmodified local `claude`, does not read or store its login information, and does not offer a way to "log in to Claude inside Loop Now". Variables such as `ANTHROPIC_API_KEY` in the environment are not passed to it. You need to install Claude Code on this computer and log in from a terminal first; "Global settings > Agent runtimes" shows whether it was found, its version and its login status.
- Such an Agent runs with your real home directory: when it runs commands such as gh or git it uses your own logins, as if "Use local logins" were turned on for it alone (regardless of that global switch). Like Pi Agents, it runs commands directly without asking for confirmation. The Agent's own folder, task copies and reclaiming are unchanged.
- Your personal Claude Code settings are not loaded (CLAUDE.md, hooks, MCP, plugins, built-in skills, auto memory), and the only skills the Agent sees are those the platform provides. Only tools that act on the Agent itself are kept (running commands, reading and writing files, skills, subtasks, web search); sending messages to other Claude sessions on this computer, mobile push notifications, cloud routines, scheduled wake-ups and the like are not provided, and scheduling and notifications use Loop Now's own sleep and inbox.
- Plugins: skills and MCP tools work; Pi extensions do not apply, so there are no `/pi:` commands and no model providers from plugins, and rules injected through extensions are not available either. Plugins that contain only Pi extensions are marked in the Agent's plugin grants.
- Switching the model provider between Pi and Claude Code starts a new session: the original session is kept but not carried over, and pending sleeps are cancelled. You are asked to confirm before saving; you cannot switch while the Agent is replying.
- Claude Code writes its session records itself under `~/.claude/projects/`, separated by the Agent's working directory. When an Agent is deleted or a task is reclaimed, Loop Now first archives these records into its own data directory and then uses `claude purge` to remove just that copy, leaving the records of your everyday Claude Code use untouched.
- The run log shows the status of the subscription limit (such as the 5-hour limit and its reset time). Usage is recorded as one entry per model per turn, and a turn that was interrupted records no usage.
- Known limitations: verified only on macOS with Claude Code 2.1.322, and not verified on Windows; Claude Code Agents in tasks and plugins' MCP tools have only passed automated tests and have not been verified with a real Claude Code; if Claude Code's arguments or output change after it is upgraded, Loop Now may need an update.

### Local mode

- A fourth switch, "Use local logins", is added. It is off by default (and stays off after upgrading) and asks for confirmation once when turned on. Once on, Agents directly use your logins for the tools on this computer, which is the same as acting as you, and all Agents share them (Agents in tasks too); CLIs that already have an account configured for the Agent in Loop Now still use the configured account. It is independent of "Use local CLIs": with only this one on, only commands Agents could already run can use these logins.

### Model providers from plugins

- Pi extensions in the plugin market can bring model providers and subscription logins. After you confirm an install (or update), Loop Now reads the providers and models the extension registers and lists them under "Model providers" in the plugin details; providers that come with a login enter the model catalog.
- Subscription accounts are managed per project: under "Model accounts" in project settings, choose the plugin's provider and log in (browser login or device code; the extension decides which methods exist), then select the account in the Agent config. The plugin must first be granted to the Agent before its provider can be chosen in the model config; it cannot be chosen directly when creating an Agent, so create the Agent and change it afterwards.
- The login state is saved and refreshed by the extension itself and kept in Loop Now's data directory (readable only by the current user); it is not stored in the database or in backups; Agents in the same project that use the same account share one copy. A task keeps using the login from when it started, and logging in again does not affect tasks in progress.
- Uninstalling a plugin keeps each project's subscription accounts by default, and they are restored after reinstalling; they are deleted as well when "Also delete the data folder" is checked.
- With "Use local logins" on, such providers use the extension's own login on this computer rather than the project account; when this computer has no such login, starting the Agent fails right away with an error that explains why.
- The first one available is the community extension pi-grok-cli (a SuperGrok or X Premium subscription; not official from xAI), installed from the official plugin market.
- Agents that do not belong to any project do not support such providers yet.

### Fixed text given to models is now in English

- All fixed text the platform gives to models is now in English: the paragraphs the platform appends to the system prompt (folders and context, local directories, local logins and so on), the run ID line at the start of each message, the notices and reminders the platform sends to Agents (sleep due, task node started, Inbox reminders, question status, task notices to the Manager and so on), loopctl's skill instructions and command descriptions, and the prompts official plugins give to models. These used to be in Chinese, so an Agent you spoke to in English often replied in Chinese; newly started sessions now follow the language you use. In existing conversations the history is still in Chinese, and the model may keep replying in Chinese.
- Error messages, failure reasons and UI copy are unchanged.
- Side effect: a few pieces of platform text that are both read by the model and shown in the console (the body of platform reminders in a conversation, task notices, the "question has expired" notice, the original-recipient note on forwarded messages) appear in English in the Chinese UI as well.

### Console

- Typing "/" in the chat input box brings up Pi's command list (extension commands, skills, prompt templates), shown as `/pi:<name>`; choose with ↑↓ and fill in with Enter or Tab. Sending `/pi:<name> arguments` makes Pi run that command; when the command handles everything itself and there is no model reply, the turn shows "Command ran; no reply". The list is available only after the Agent has run once. A `/xxx` without `pi:` works as before: it is first offered to plugins to claim, and if none claims it, it is sent to the model as ordinary text.
- In a project, the number of running tasks is shown next to "Tasks" in the left sidebar (preparing, waiting and blocked tasks are not counted); nothing is shown when it is 0. It updates automatically within a few seconds after a task starts or ends, and immediately when you open the tasks page, with no need to refresh the page.
- The "Pi process" column on the overview is renamed "Process", and "Pi cold starts / Pi crashes" on the Stats page become "Cold starts / Process crashes": these numbers cover the processes of both runtimes.

### Fixes

- Windows: an Agent process that had just exited was occasionally misjudged as still running, which made a stop or handover report `runtime_stop_unconfirmed`.
- Run timeline: when the last tool call and the end fall at the same instant, the "end" entry is no longer placed before the tool call.

### Server

- New `GET /agents/{agentId}/commands` (the command list from Pi's last start) and `POST /projects/{projectId}/model-auth/operations/{operationId}/input` (answers a question asked in the middle of a login); `GET /model-providers` can take `agentId` and returns whether each plugin provider is available to that Agent and why.
- Plugin manifests and market entries gain an optional `providerState`: it declares which paths under HOME the provider has saved along with the project account.
- New `GET /projects/{projectId}/tasks/counts` (console only): returns the number of unfinished tasks in the project by status.
- New `GET /runtimes` (console only): whether each runtime is available and its version, plus the path and login status of the local Claude Code (without email or organization). Agents gain a read-only `runtime` (`pi` / `claude-code`, determined by the model provider); model providers gain `runtime`, and `source` gains `local_cli`.
- Failure reasons gain `runtime_unavailable`, `runtime_login_required`, `runtime_start_failed`, `runtime_exited` and `runtime_error` (used by the Claude Code runtime; Pi's `pi_*` are unchanged); process entries in the timeline gain an optional `runtime`, and there is a new `model_rate_limit` entry.

## v0.2.2

New "Local mode": lets Agents directly use the directories, git credentials and commands already on this computer. Each of the three has its own switch under "Global settings > Local mode"; all are on by default, and after upgrading too.

### Local mode

- Bind local directories: register local directories (an absolute path plus a note) in project settings and in the Agent config; those registered on a project apply to all Agents in the project. The Agent's own folder is unchanged; these directories are additional places it is told it can work in. The Agent's changes there land directly on the real files, in tasks too, without going through a task copy; the list only informs the Agent and is not access isolation. A directory that does not exist is marked, and the Agent is not told about it for the time being.
- Use local git identity: for "Pull from Git", HTTPS addresses can use the git credentials saved on this computer (such as in the keychain) and SSH addresses can use the keys in ssh-agent, so private repositories outside GitHub can be pulled. SSH addresses using keys under `~/.ssh` have always worked and are not affected by this switch. When the Agent has a GitHub account configured, github.com still uses only that account.
- Use local CLIs: Agents can run the commands installed on this computer (your PATH is appended after the Agent's PATH); for their logins, these commands still use the accounts configured in Loop Now. PATH is read once when the server starts, so newly installed tools are seen only after restarting Loop Now.
- When a pull fails, "Authentication failed" and "SSH host key not verified" are told apart, each with what to do next.

### Server

- `loop-server import-postgres` now first builds the baseline schema, imports and verifies the data, and only then applies the later migrations.

## v0.2.1

Fixes external identities and `loopctl` not working in the desktop app.

### Desktop app

- External identities and `loopctl` now work: the desktop app automatically opens the external TLS port on this machine (127.0.0.1); the port is chosen by the system the first time and reused afterwards, and the certificate is a self-signed one maintained by the server itself (`~/Library/Application Support/Loop Now/<profile>/shell/tls/cert.pem`). The menu bar icon gains "External Identity Connection...", which shows the address, the certificate location and the command that sets the token up in `loopctl`, each copyable with one click. `lne_` tokens created earlier do not need to be reissued. Only connections from this machine are accepted for now.

### Server

- New `LOOP_NOW_EXTERNAL_TLS_SELF_SIGNED=<dir>`: the external port uses a self-signed certificate that the server maintains in that directory (`cert.pem` and `key.pem`, generated when missing or close to expiry, covering the loopback addresses and the host the external listener is bound to); mutually exclusive with `LOOP_NOW_EXTERNAL_TLS_CERT` / `LOOP_NOW_EXTERNAL_TLS_KEY`. When the external port is open, the ready file gains an `externalUrl` entry.

## v0.2.0

This version switches storage to SQLite, no longer needs PostgreSQL or Redis, and introduces the macOS desktop app. Upgrading from v0.1.0 requires a one-time data import; see "Upgrading from v0.1.0" below.

### Desktop app (macOS Apple Silicon)

- One DMG carries the server, the console, Node 24.21 and Pi 1.4.0; nothing else needs to be installed. Download `loop-now-desktop-<version>-mac-arm64.dmg` and drag the app into "Applications".
- The menu bar icon shows the running status and lets you open the window, open in the browser, set launch at login, view logs, restart and quit. When you close the window, the server and the Agents keep running in the background.
- Alerts from the page appear as system notifications and as an unread count on the Dock; external links open in the system browser.
- Data is kept separate from a source installation: the database and daily backups are in `~/Library/Application Support/Loop Now/default/data`, Agent workspaces in `/Users/Shared/loop-now-desktop/default`, and logs in `~/Library/Logs/Loop Now/default`. `open -a "Loop Now" --args --profile=<name>` runs it with a separate, independent set of data.
- The package is not yet notarized by Apple: the first time you open it, go to "System Settings > Privacy & Security" and click "Open Anyway". "Check for updates" in the menu bar only announces a new version and opens the download page; it does not install automatically.
- Only an Apple Silicon build exists for now. The external TLS port that external identities and `loopctl` need cannot be opened in the desktop app yet.

### Storage uses SQLite only

- Running needs only one `loop-server` and one data directory (`LOOP_NOW_DATA_DIR`, default `~/.loop_now`). The database is under `db/` inside it and is created automatically on first start.
- A backup is made automatically every day to `<data dir>/backups`, keeping the latest 7 (changeable with `LOOP_NOW_BACKUP_DIR` and `LOOP_NOW_BACKUP_KEEP`); `loop-server backup <dir>` makes a manual backup at any time, even while the server is running.
- Credentials are still stored in plain text in the database file in the data directory, and other processes of the same user can read them directly. Protect the data directory and the backups.

### Release bundles

- Each version provides server release bundles on GitHub Releases, for macOS (Apple Silicon, Intel) and Linux (x86_64, ARM64). A bundle contains `loop-server` with the console built in, `loopctl`, the plugin host, the official plugins, plus Node 24.21.0 and Pi 1.4.0, so after unpacking there is no need to install Node or Pi separately. The console is served at the root path of the server port (default `http://127.0.0.1:8780/`).
- Checksums for all files are in `SHA256SUMS`.

### Console

- Project settings > Model accounts: the provider is now chosen from a searchable panel. Providers are grouped by purpose and show their name, aliases and regional variants; providers that already have an account come first. Providers that need only an API key open the form directly, and Codex goes straight to login. Account rows show the provider name, id and authentication method, and the update time is formatted for the console's language.
- The plugin details page and the preview before installing or updating show the plugin's README (chosen by the console language); plugins that come from git show a repository link. All official plugins have READMEs in Chinese and English.
- The console supports English: it follows the browser language by default, can be switched in "Global settings", and can also be set with `?lang=`.
- Global settings > Model settings can edit the native `models.json` of the pinned Pi version, to add custom providers or override built-in ones. `apiKey` and `headers` accept only environment variable references of the form `$NAME`; real credentials are still configured in the project's model accounts.

### Plugins and tools

- `mcpServers` in the plugin manifest supports streamable HTTP entries (`http://` or `https://` addresses).
- A plugin's `displayName` and `description` can be written per language, and the console shows them in the current language.
- When replying in a plugin's thread, an Agent can ask a question with options, and the plugin answers with the SDK's `api.channels.answer`; the `config.projects` a plugin receives contains only the projects that have it enabled.
- The mysql and gcloud CLI tools support Linux/arm64.
- New all-in-one Docker Compose setup, with ports bound only to the local loopback address.

### Upgrading from v0.1.0

v0.1.0 keeps its data in PostgreSQL, and v0.2.0 needs it imported into SQLite once. The import only reads the old database and does not modify it, so if you need to roll back, the old version can still run on the old database (data created after the switch does not go back into the old database).

1. The import requires the old database to be migrated to the last migration of the PostgreSQL version, and v0.1.0 is two migrations short of that. First check out the tag `pg-final` (the last commit of the PostgreSQL version), build from source, start it once with your original configuration, and stop the server once the migrations have finished.
2. With v0.2.0's `loop-server`: point `LOOP_NOW_DATA_DIR` at a data directory that has no database yet (the default `~/.loop_now` is fine as long as it has no `db/` yet), set `LOOP_NOW_DATABASE_URL` to the old database, and run `loop-server import-postgres` once. It copies all data within one consistent snapshot, verifies row counts, foreign keys and integrity, and prints the row count of every table; if any step fails, no new database is left behind.
3. Keep your original `LOOP_NOW_WORK_ROOT` and start v0.2.0 on this data directory. Redis is no longer needed after that.

### Breaking changes

- PostgreSQL and Redis are no longer used. `LOOP_NOW_REDIS_URL`, `LOOP_NOW_REDIS_KEY_PREFIX`, `LOOP_NOW_LOCK_TTL`, `LOOP_NOW_LOCK_RENEW_INTERVAL` and `LOOP_NOW_RUN_TEXT_TTL` have been removed and are no longer read even if set; `LOOP_NOW_DATABASE_URL` is read only by `loop-server import-postgres` during the import.
- The health endpoint `GET /api/v1/health` now returns `{ok, database}`: the `postgres` and `redis` fields are gone, and `database` carries the database status, WAL size and warnings. `loopctl health` now shows the database status as well.
- A data directory and a work root can each be used by only one server at a time. Exit codes for startup failures are fixed: 2 for a configuration error, 3 when the data directory or work root is in use by another server, 4 when the listen address is in use, and 1 for other errors.
- A reply in progress is kept only in memory: when the server is stopped normally, the reply ends with the content generated so far and is marked as interrupted; when the server crashes, that content is lost (it used to be stored in Redis).
- Lifecycle events, tool call events and audit logs are kept only for the latest 90 days and are cleaned up once a day.
- The default organization and default project created by a new installation are both named `default` (previously “默认组织” and “默认项目”, Chinese for "Default organization" and "Default project"); existing data is not affected.
