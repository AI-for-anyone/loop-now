// The demo's sample content in Chinese (src/demo/data.ts builds the sample computer, project, Agents, conversations and
// task from it; src/demo/replies.ts picks the canned replies). The English table is ../en-US/sample.ts.
export const sample = {
  computerName: '演示用的 Mac',
  builderPrompt: '你在 notes-app 里做功能：改代码、跑测试，做完说清改了哪些文件。',
  reviewerPrompt: '你审查别人的改动：看代码和测试，指出问题，没问题就放行。',
  builder: {
    ask1: '给笔记列表加一个导出 Markdown：一个按钮，每条笔记导出成一个 .md 文件。',
    reply1:
      '做好了。笔记列表上多了一个 **导出** 按钮，会把每条笔记写成一个 `.md` 文件，放进你选的文件夹。\n\n' +
      '- `src/export/markdown.ts`：把笔记转成 Markdown（标题用 `#`，标签写在最后一行）\n' +
      '- `src/components/NotesToolbar.tsx`：导出按钮\n' +
      '- `markdown.test.ts` 新增 6 个测试，全部通过\n\n' +
      '图片先保留成链接；要连图片一起复制的话告诉我。',
    ask2: '不错。笔记页里也把 Markdown 渲染出来预览。',
    working: '预览我打算用 **marked**，一个小巧的 Markdown 库。项目里还没有它，需要先装上。',
    approvalTitle: 'npm install marked',
    approvalDetail: 'npm install marked@15 --save',
    approved:
      '\n\n装好了。笔记页现在用 marked 渲染预览，笔记里的原始 HTML 会被转义，不会执行。\n\n' +
      '- `src/components/NotePreview.tsx`：新的预览区\n' +
      '- 测试：41 个，全部通过',
    rejected: '\n\n好，不加库了。预览先保持纯文本；需要的话我可以自己写一个很小的渲染器。',
  },
  reviewer: {
    ask1: '#7 走到审查这一步时，帮我看一下导出的改动。',
    reply1: '好的。轮到我的时候我会看代码和测试，有问题会写清楚在哪一行、为什么。',
  },
  task: {
    title: '笔记导出为 Markdown',
    goal: '笔记列表可以把笔记导出成 Markdown 文件，带测试。',
    doneTitle: '按标签搜索笔记',
    doneGoal: '搜索框支持 #标签，只列出带这个标签的笔记。',
    buildTitle: '实现',
    buildDescription: '按要求实现并补上测试，提交改动。',
    reviewTitle: '审查',
    reviewDescription: '审查改动：看代码和测试，通过或者打回。',
    prTitle: '合并请求',
    prDescription: '开合并请求并跟到合并。',
    builtLabel: '做完了',
    passedLabel: '审查通过',
    failedLabel: '要修改',
    buildMessage: '按目标实现：笔记列表可以把笔记导出成 Markdown 文件，带测试。',
    buildReply: '做好了：导出按钮、`src/export/markdown.ts` 和 6 个测试，已提交到 task/7-markdown-export。',
    buildSummary: '导出按钮，每条笔记一个 .md 文件；6 个测试通过。',
    reviewMessage: '审查 task/7-markdown-export 上的改动：导出按钮，每条笔记一个 .md 文件；6 个测试通过。',
    reviewReply: '正在看 `src/export/markdown.ts`：标题和标签处理得对。还在检查文件名里的特殊字符……',
  },
  replies: {
    hello:
      '你好！这里是演示，我碰不到任何文件。在你自己的电脑上，我会是一个编程 Agent（Claude Code、Codex、Pi……），' +
      '在你的项目里干活；你在这里、或者用手机，都能看到每一步、批准要紧的操作。',
    abilities:
      '在 Loop Now 里我是项目的一个 Agent，可以：\n\n' +
      '- 在我的文件夹里写代码、改代码\n' +
      '- 跑命令（要紧的命令会先问你，就像上面那张批准卡片）\n' +
      '- 接任务里的一步，做完交给下一步\n' +
      '- 给其他 Agent 或者你发消息、提问\n\n' +
      '左边的“任务”里有一个正在进行的任务，可以点进去看看。',
    task:
      '任务是一条流程：比如 实现 → 审查 → 合并请求，每一步交给一个 Agent。' +
      '左边打开“任务”，#7 正走到审查这一步。在真的 Loop Now 里，项目经理 Agent 会帮你把需求拆成这样的流程。',
    approval:
      'Agent 想做要紧的事（装依赖、删文件、联网）时，会停下来等你批准或拒绝，拒绝时还可以告诉它为什么。' +
      '去 builder 的对话里试试那张卡片。',
    fallback: (text: string) =>
      `收到：“${text}”。\n\n在真的 Loop Now 里，这条消息会交给你电脑上的编程 Agent，你会在这里看着它一步步干活。` +
      '这个演示只有写好的回复。想真的用起来，就[安装 Loop Now](/zh/)。',
    readTool: 'Read',
  },
} as const
