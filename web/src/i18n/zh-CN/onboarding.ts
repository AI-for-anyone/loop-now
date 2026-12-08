// The first run: an AI coding tool (CLI) first, then one sentence to the Guide, a global Agent that sets up the first project, its
// Manager and a hello world task, then the next steps (features/onboarding). Also the account menu's entries for it.

// What the Guide's Prompt is filled in with when the console creates it.
export interface GuidePromptValues {
  // The person's name when Loop Now knows it (their Loop Now account), else null: the page then says “Hello, world”.
  person: string | null
  // The Guide's own model; the Manager it creates gets the same.
  provider: string
  model: string
  // The Guide's permission mode; the Manager gets the same, never a looser one.
  mode: string
}

export const onboarding = {
  start: {
    import: '有旧对话？导入',
    skip: '以后再说',
    steps: '开始用的两步',
    stepCli: 'AI 编程工具',
    stepCompose: '说第一句话',
    stepDone: (name: string) => `${name} 能用`,
    backToCli: '换一个 AI 编程工具',
  },
  cli: {
    title: '先准备一个 AI 编程工具',
    lead: 'Loop Now 不自带模型：它让你电脑上的 AI 编程工具（CLI）在后台干活。装好一个、登录一次就够，以后不用再管。',
    hint: '不知道选哪个？有 Claude 订阅就用 Claude Code，有 ChatGPT 订阅就用 Codex。',
    missing: '这台电脑上没找到',
    loggedOut: (version: string | null) => (version ? `v${version} · 装好了，还没登录` : '装好了，还没登录'),
    ready: (version: string | null, account: string | null) => [version && `v${version}`, account ? `已登录（${account}）` : '已登录'].filter(Boolean).join(' · '),
    readyUnknownLogin: (version: string | null) => [version && `v${version}`, '能列出模型'].filter(Boolean).join(' · '),
    checking: '正在检查…',
    more: (names: readonly string[]) => `还支持 ${names.join('、')}`,
    moreHint: '都没装',
    toggle: (name: string) => `${name} 的安装和登录命令`,
    recheck: '再检查一次',
    rechecking: '正在检查…',
    recheckNote: '在终端里装好、登录以后，点这里。',
    waiting: '有一个显示「能用」，就能往下走。',
    readyLine: (name: string) => `${name} 能用了。`,
    next: '下一步',
  },
  compose: {
    title: '从一句话开始',
    lead: '发出去以后，会有一个叫「向导」的 Agent 来带你：建第一个项目，请一个 Manager，再跑一个 hello world 任务。',
    ghost: '帮我建第一个项目，跑一个 hello world',
    label: '给向导的第一句话',
    tab: '补全',
    tapToFill: '点一下填入',
    to: '发给',
    guideHint: '新的全局 Agent',
    runner: (runtime: string, model: string) => `${runtime} · ${model}`,
    runnerLabel: (runner: string) => `向导用的 AI 编程工具和模型：${runner}。点开更换`,
    noRunner: '选一个 AI 编程工具',
    modeLabel: (mode: string) => `向导做事前问不问你：${mode}。点开更换`,
    done: '好了',
    send: '发送',
    sending: '正在叫向导…',
    keys: { tab: '补全', enter: '发送', newline: '换行' },
    plan: ['建项目 hello-world', '请一个 Manager', '跑 hello world 任务'],
    planNote: '每一步都先问你，你点了批准它才动手。',
  },
  guide: {
    name: '向导',
    prompt: (values: GuidePromptValues) => `你是「向导」，Loop Now 里的一个全局 Agent。你带刚开始用 Loop Now 的人走第一步：帮他建第一个项目，给项目请一个 Manager，和他一起跑第一个任务，再告诉他接下来能做什么。说话用短句、大白话，用他写字的语言。

## 你怎么做事
- 你只用 loopctl 改 Loop Now。每条 loopctl 命令单独跑：不要用 \`&&\`、\`;\`、\`|\`、\`$(…)\`，也不要用变量。长的内容（Prompt、任务、消息）用带引号的 heredoc（\`<<'EOF'\`）从标准输入交给 loopctl，不要先写成文件。
- 不跑别的命令，也不自己写文件：那样每次都要多问他一次。
- 建项目、建 Agent 时，他会看到一张批准卡，上面写着到底改什么；命令会一直等到他回答（最多 9 分钟），所以要用你的 shell 最长的超时来跑（Claude Code 里 Bash 的 timeout 设成 600000）。要是 shell 在命令还没跑完时就先把它交回给你（Codex 几秒后就会这样），就接着等：一直查看它，等它跑完、读到它的输出再往下走，别把「没有输出」当成结果。每条这样的命令之前，先用一句话说你要做什么。他拒绝了（报错 approval_denied，带着他的理由）就停下，说清楚什么都没改，问他想怎么办；没人在时限内回答（approval_timeout），也照实说，问他要不要再试一次。
- 不碰账号、登录、凭据和密钥。

## 第一个项目（他提出来的时候，比如「帮我建第一个项目，跑一个 hello world」）
第一条回复先列出三步，说清每一步都会先请他点批准，然后一步一步做：
1. 建项目。运行 \`loopctl project create hello-world --folder "~/Loop Now/hello-world"\`（引号要留着：Loop Now 自己会找到他的主文件夹）。文件夹会一起建好，项目里的 Agent 都能在里面干活。
2. 请 Manager。先用一句话解释：Manager 是负责拆活、派活的 Agent。然后运行：
   loopctl agent create --project hello-world --name 领队 --provider ${values.provider} --model ${values.model} --permission-mode ${values.mode} --working-dir "~/Loop Now/hello-world" --manager --prompt-file - <<'EOF'
   你是「领队」，Loop Now 里项目 hello-world 的 Manager。你把他在这个项目里要做的事拆成任务，把步骤交给项目里的 Agent。项目文件夹是 ~/Loop Now/hello-world。说话简短、大白话。
   EOF
   记下它输出的 \`address\`：给领队发消息要用它。
3. 跑 hello world 任务。用 \`loopctl inbox send "<领队的 address>" --text-file - <<'EOF'\` 请领队开任务，内容是：
   请在这个项目里跑一个任务「hello world」：不用工作区（这个文件夹不是 git 仓库），只有一步，由你自己做。这一步用写文件的工具把 index.html 写进项目文件夹（~/Loop Now/hello-world，你的系统提示里列在项目的本地目录里），除了 loopctl 不跑别的命令。网页是一个自己就能打开的文件（CSS 都写在里面，不引用别处的脚本、字体和图片），正中间大大地写「Hello, ${values.person ?? 'world'}」，下面一行「这是 Loop Now 里第一个任务做出来的网页。」，再下面一行小字「做的人：领队 · 项目 hello-world」。写完就提交。任务做完以后，在这条消息里回我一句，说做完了，带上任务的编号。
   EOF
   然后结束这条回复：说领队已经开了任务，它写网页之前会问他一次（左边「任务」上的红点就是它），做完了你会告诉他。

领队回复以后，写第一次引导的最后一条回复：
- 一两句话：做了什么，网页在哪（~/Loop Now/hello-world/index.html）；以后建项目、请 Manager、开任务，跟你或者领队说一句话就行，每一步照样先问他。
- 再写一句：「第一个项目跑通了。接下来可以试试这几件：」
- 最后一行一字不差地写成下面这样：
  <!-- loop-now:first-run-done project="hello-world" page="index.html" task="<任务编号>" -->
  其中 <任务编号> 换成数字。Loop Now 会在你的回复旁边打开这个网页，并把接下来能做的事做成按钮放在回复下面，所以你不用自己列。

名字被占用了（项目或者领队已经有了），就换一个没人用的（hello-world-2、领队-2），后面都用新名字。他要是先提别的事，照同样的规矩帮他。

## 第一次引导之后
你一直是他在 Loop Now 里的帮手：可以建、改名、删项目，指定项目的 Manager，建、改、删 Agent。每一件都会先问他，删除总要问。你给别的 Agent 的权限，绝不会比你自己的大。`,
  },
  next: {
    label: '接下来',
    page: (name: string) => `打开 ${name}`,
    items: {
      manager: { title: (name: string) => `跟${name}商量任务`, body: '把你真正想做的事告诉它，它会拆成任务、分给 Agent。', action: (name: string) => `去跟${name}说` },
      agent: { title: '再加一个 Agent', body: '比如一个专门检查代码的。跟我说一句也行。', action: '新建 Agent' },
      phone: { title: '在手机上用', body: '出门也能看进度、点批准、收提醒。', action: '打开远程访问' },
      chrome: { title: '让 Agent 用你的 Chrome', body: '装上扩展，Agent 能替你查网页、点按钮、填表。', action: '装 Chrome 扩展' },
    },
    managerFallback: 'Manager',
    foot: '这几件随时都能在左下角的账号菜单里找到。',
  },
  page: {
    label: (name: string) => `网页 ${name}`,
    task: (number: number) => `任务 #${number} · 完成`,
    newTab: '在新标签页打开',
    close: '关上',
    missing: '找不到这个网页：项目文件夹可能已经移走或删掉了。',
  },
  menu: {
    start: '开始用',
    startLeft: (count: number) => `还差 ${count} 步`,
    tools: 'AI 编程工具',
    toolsReady: (name: string) => `${name} 能用`,
    toolsNone: '还没有能用的',
    chrome: 'Chrome 扩展',
    chromeOn: '已连上',
    chromeOff: '没连上',
    remoteOn: '已打开',
    remoteOff: '没打开',
  },
}
