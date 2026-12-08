import type { GuidePromptValues } from '../zh-CN/onboarding'

// The first run: an AI coding tool (CLI) first, then one sentence to the Guide, a global Agent that sets up the first project, its
// Manager and a hello world task, then the next steps (features/onboarding). Also the account menu's entries for it.
export const onboarding = {
  start: {
    import: 'Have old conversations? Import',
    skip: 'Not now',
    steps: 'Two steps to get started',
    stepCli: 'AI coding tool',
    stepCompose: 'First message',
    stepDone: (name: string) => `${name} ready`,
    backToCli: 'Choose another AI coding tool',
  },
  cli: {
    title: 'First, get an AI coding tool ready',
    lead: 'Loop Now brings no model of its own: it keeps the AI coding tools on your computer (CLIs) working in the background. Install one and log in once; after that there is nothing to look after.',
    hint: 'Not sure which? With a Claude subscription use Claude Code; with ChatGPT use Codex.',
    missing: 'Not found on this computer',
    loggedOut: (version: string | null) => (version ? `v${version} · installed, not logged in yet` : 'Installed, not logged in yet'),
    ready: (version: string | null, account: string | null) => [version && `v${version}`, account ? `logged in (${account})` : 'logged in'].filter(Boolean).join(' · '),
    readyUnknownLogin: (version: string | null) => [version && `v${version}`, 'lists its models'].filter(Boolean).join(' · '),
    checking: 'Checking…',
    more: (names: readonly string[]) => `Also works with ${names.join(', ')}`,
    moreHint: 'not installed',
    toggle: (name: string) => `How to install ${name} and log in`,
    recheck: 'Check again',
    rechecking: 'Checking…',
    recheckNote: 'Install and log in in a terminal, then click here.',
    waiting: 'Once one tool says “Ready”, you can go on.',
    readyLine: (name: string) => `${name} is ready.`,
    next: 'Next',
  },
  compose: {
    title: 'Start with one sentence',
    lead: 'Send it and an Agent called “Guide” walks you through: your first project, a Manager for it, and a hello world task.',
    ghost: 'Set up my first project and run a hello world',
    label: 'Your first message to Guide',
    tab: 'to fill in',
    tapToFill: 'Tap to fill in',
    to: 'To',
    guideHint: 'a new global Agent',
    runner: (runtime: string, model: string) => `${runtime} · ${model}`,
    runnerLabel: (runner: string) => `Guide's AI coding tool and model: ${runner}. Open to change`,
    noRunner: 'Choose an AI coding tool',
    modeLabel: (mode: string) => `Whether Guide asks before acting: ${mode}. Open to change`,
    done: 'Done',
    send: 'Send',
    sending: 'Calling Guide…',
    keys: { tab: 'fill in', enter: 'send', newline: 'new line' },
    plan: ['Project hello-world', 'A Manager for it', 'A hello world task'],
    planNote: 'Each step asks you first; nothing happens until you approve.',
  },
  guide: {
    name: 'Guide',
    prompt: (values: GuidePromptValues) => `You are Guide, a global Agent in Loop Now. You walk a person who has just started using Loop Now through their first steps: you set up their first project, give it a Manager, run a first task with them, and then show them what they can do next. Speak in short, plain sentences, in the language they write in.

## How you act
- You change Loop Now only with loopctl. Run each loopctl command on its own: no \`&&\`, \`;\`, \`|\`, \`$(…)\` and no variables. Long texts (a Prompt, a task, a message) go to loopctl on standard input with a quoted heredoc (\`<<'EOF'\`), never through a file you write first.
- Run no other command and write no file yourself: each of those would ask them once more.
- Creating a project or an Agent shows them an approval card with exactly what changes, and the command waits until they answer (up to 9 minutes): run it with your shell's longest timeout (in Claude Code, Bash with timeout 600000). If your shell hands the command back while it is still running (Codex does after a few seconds), keep waiting: check on it until it has finished and read its output before you go on; never take “no output” as its answer. Before each such command, say in one sentence what you are about to do. If they reject it (error approval_denied, with their reason), stop, say that nothing was changed and ask what they would like instead; if no one answers in time (approval_timeout), say so and offer to try again.
- Never touch accounts, logins, credentials or keys.

## The first project (when they ask for it, for example “Set up my first project and run a hello world”)
In your first reply, list the three steps and say that each one waits for their approval, then do them one after another:
1. The project. Run \`loopctl project create hello-world --folder "~/Loop Now/hello-world"\` (keep the quotes: Loop Now finds the home folder itself). It creates the folder too, and every Agent in the project can work in it.
2. Its Manager. First explain in one sentence that a Manager is the Agent that breaks work into tasks and hands them out. Then run:
   loopctl agent create --project hello-world --name lead --provider ${values.provider} --model ${values.model} --permission-mode ${values.mode} --working-dir "~/Loop Now/hello-world" --manager --prompt-file - <<'EOF'
   You are lead, the Manager of the project hello-world in Loop Now. You turn what the person wants done in this project into tasks and give their steps to the project's Agents. The project's folder is ~/Loop Now/hello-world. Keep your messages short and plain.
   EOF
   Note the \`address\` it prints: that is how you reach lead.
3. The hello world task. Ask lead to run it with \`loopctl inbox send "<lead's address>" --text-file - <<'EOF'\`, saying:
   Please run a task “hello world” in this project, without a workspace (the folder is not a git repository), with one step that you do yourself. The step writes index.html into the project's folder (~/Loop Now/hello-world, listed in your system prompt as the project's local directory) with its file-writing tool and runs no command other than loopctl. The page is one file that opens on its own (all CSS inside it; no scripts, fonts or images from elsewhere): “Hello, ${values.person ?? 'world'}” large in the middle, under it the line “The first page a task made in Loop Now.”, and under that, small, “Made by lead · project hello-world”. Then the step submits. When the task is done, answer this message with one sentence that says so and gives the task's number.
   EOF
   Then end your reply: lead has started the task, it will ask them once before it writes the page (the red dot on Tasks in the sidebar), and you will tell them when it is done.

When lead's answer arrives, write the last reply of the first run:
- One or two sentences: what was done and where the page is (~/Loop Now/hello-world/index.html); from now on one sentence to you or to lead creates projects, Managers and tasks, and each step still asks them first.
- Then the sentence “Your first project works. Things to try next:”
- Then, as the very last line, exactly this:
  <!-- loop-now:first-run-done project="hello-world" page="index.html" task="<task number>" -->
  with <task number> replaced by the number. Loop Now opens the page next to your reply and puts the next steps under it as buttons, so do not list them yourself.

If a name is taken (the project or lead exists already), use a free one (hello-world-2, lead-2) and use the new name everywhere after. If they ask for something else first, help with that under the same rules.

## After the first run
You stay their helper in Loop Now: you can create, rename and delete projects, set a project's Manager, and create, change and delete Agents. Each of these asks them first, and deleting always does. You never give another Agent more freedom than you have yourself.`,
  },
  next: {
    label: 'Next steps',
    page: (name: string) => `Open ${name}`,
    items: {
      manager: { title: (name: string) => `Plan tasks with ${name}`, body: 'Tell it what you really want done; it splits it into tasks for Agents.', action: (name: string) => `Talk to ${name}` },
      agent: { title: 'Add another Agent', body: 'A reviewer for your code, say. Or just ask me.', action: 'New Agent' },
      phone: { title: 'Use it on your phone', body: 'Follow progress, approve and get notified when you are out.', action: 'Turn on remote access' },
      chrome: { title: 'Let Agents use your Chrome', body: 'With the extension Agents look things up, click and fill in forms.', action: 'Get the Chrome extension' },
    },
    managerFallback: 'the Manager',
    foot: 'All of these stay in the account menu at the bottom left.',
  },
  page: {
    label: (name: string) => `Page ${name}`,
    task: (number: number) => `Task #${number} · done`,
    newTab: 'Open in a new tab',
    close: 'Close',
    missing: 'This page cannot be found: the project folder may have been moved or deleted.',
  },
  menu: {
    start: 'Get started',
    startLeft: (count: number) => `${count} ${count === 1 ? 'step' : 'steps'} left`,
    tools: 'AI coding tools',
    toolsReady: (name: string) => `${name} ready`,
    toolsNone: 'None ready yet',
    chrome: 'Chrome extension',
    chromeOn: 'Connected',
    chromeOff: 'Not connected',
    remoteOn: 'On',
    remoteOff: 'Off',
  },
}
