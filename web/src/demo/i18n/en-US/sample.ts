import type { SampleCopy } from '..'

// The demo's sample content in English (the authoritative table; the Chinese one is ../zh-CN/sample.ts).
export const sample = {
  computerName: 'Demo Mac',
  builderPrompt: 'You build features in notes-app: change the code, run the tests, and say which files you changed.',
  reviewerPrompt: "You review other people's changes: read the code and the tests, point out problems, pass it when it's good.",
  builder: {
    ask1: 'Add a Markdown export to the notes list: one button, one .md file per note.',
    reply1:
      'Done. The notes list has an **Export** button now; it writes one `.md` file per note into a folder you pick.\n\n' +
      '- `src/export/markdown.ts`: turns a note into Markdown (the title as `#`, tags on the last line)\n' +
      '- `src/components/NotesToolbar.tsx`: the button\n' +
      '- 6 new tests in `markdown.test.ts`, all passing\n\n' +
      'Images stay links for now; say if you want them copied too.',
    ask2: 'Nice. Render the Markdown as a preview in the note view too.',
    working: "I'll render the preview with **marked**, a small Markdown library. It isn't in the project yet, so I need to add it first.",
    approvalTitle: 'npm install marked',
    approvalDetail: 'npm install marked@15 --save',
    approved:
      '\n\nInstalled. The note view renders a Markdown preview with marked now; raw HTML in a note is escaped, never run.\n\n' +
      '- `src/components/NotePreview.tsx`: the new preview\n' +
      '- Tests: 41, all passing',
    rejected: "\n\nOK, no new library. The preview stays plain text for now; I can write a tiny renderer instead if you'd like.",
  },
  reviewer: {
    ask1: 'When #7 reaches review, look at the export change for me.',
    reply1: "Will do. When it's my turn I'll read the code and the tests, and say exactly where and why if something is off.",
  },
  task: {
    title: 'Export notes as Markdown',
    goal: 'The notes list can export notes as Markdown files, with tests.',
    doneTitle: 'Search notes by tag',
    doneGoal: 'The search box understands #tag and lists only the notes with that tag.',
    buildTitle: 'Build',
    buildDescription: 'Build what the goal asks for, with tests; commit the change.',
    reviewTitle: 'Review',
    reviewDescription: 'Review the change: the code and the tests; pass it or send it back.',
    prTitle: 'Pull request',
    prDescription: 'Open the pull request and follow it until it is merged.',
    builtLabel: 'Built',
    passedLabel: 'Review passed',
    failedLabel: 'Needs changes',
    buildMessage: 'Build to the goal: the notes list can export notes as Markdown files, with tests.',
    buildReply: 'Done: the Export button, `src/export/markdown.ts` and 6 tests, committed on task/7-markdown-export.',
    buildSummary: 'Export button, one .md file per note; 6 tests pass.',
    reviewMessage: 'Review the change on task/7-markdown-export: Export button, one .md file per note; 6 tests pass.',
    reviewReply: 'Reading `src/export/markdown.ts`: titles and tags are handled right. Still checking special characters in file names…',
  },
  replies: {
    hello:
      "Hi! This is a demo, so I can't touch any files here. On your own computer I'd be a coding agent (Claude Code, Codex, Pi …) " +
      'working in your project, and you could follow every step from here or from your phone, and approve the risky ones.',
    abilities:
      "In Loop Now I'm one of a project's Agents. I can:\n\n" +
      '- write and change code in my folder\n' +
      '- run commands (risky ones wait for you first, like the approval card above)\n' +
      '- take a step of a task and hand it on to the next one\n' +
      '- message other Agents or you, and ask questions\n\n' +
      'Open **Tasks** on the left to see a task in progress.',
    task:
      'A task is a flow: for example build → review → pull request, each step done by one Agent. ' +
      "Open **Tasks** on the left: #7 is in review right now. In the real Loop Now, the project's Manager Agent turns your request into a flow like that.",
    approval:
      'When an Agent wants to do something risky (install a package, delete files, go online), it stops and waits for you to approve or ' +
      "reject it, and you can tell it why. Try the card in builder's conversation.",
    fallback: (text: string) =>
      `Got it: “${text}”.\n\nIn the real Loop Now this message would go to the coding agent on your computer, and you'd watch it work here, ` +
      'step by step. This demo only has canned replies. To try it for real, [install Loop Now](/).',
    readTool: 'Read',
  },
} satisfies SampleCopy
