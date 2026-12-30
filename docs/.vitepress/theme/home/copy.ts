// Text of the home page, one table per language. Keys match on both sides; HomePage.vue renders whichever table the page
// asks for.
import type { AskId, StepId } from './flow'

export type HomeLocale = 'en' | 'zh'

/** The console pictures behind the tabs; the ids are the picture names in docs/public/home/shots. */
export type ShotId = 'hero' | 'runner' | 'task' | 'plugins'

export interface HomeCopy {
  lang: string
  skip: string
  nav: {
    label: string
    home: string
    features: string
    install: string
    docs: string
    changelog: string
    other: string
    otherLabel: string
    github: string
    computers: string
  }
  hero: {
    /** The headline, one string per line. */
    title: string[]
    lead: string
    download: string
    /** The demo console at /demo/ (sample data, nothing runs). */
    tryDemo: string
    phone: string
    star: string
    meta: string
    latest: string
  }
  agents: { title: string; lead: string; points: string[]; names: string[]; label: string }
  console: { title: string; lead: string; label: string; demo: string; tabs: { id: ShotId; name: string; alt: string }[] }
  tasks: {
    title: string
    lead: string
    points: string[]
    /** What the moving picture shows, for people who cannot see it. */
    alt: string
    /** What the task in the drawing (flow.ts) is about, and the names of its steps. */
    job: string
    steps: Record<StepId, string>
    /** The agent line of a step that waits for the person. */
    you: string
    /** What happens now, one line for each of flow.ts's captionTimes; the last one counts the steps, agents and questions. */
    captions: string[]
    /** The first answer is the one given. */
    asks: Record<AskId, { question: string; options: [string, string] }>
    /** Under the two figures: steps done, agents at work. */
    done: string
    working: string
  }
  phone: {
    title: string
    lead: string
    points: string[]
    /** The last point: while the iPhone app is on the way, and once it can be downloaded (iphoneAppUrl in site.ts). */
    apps: { soon: string; ready: string }
    android: string
    iphone: string
    note: string
    alt: string
    pair: { title: string; address: string }
  }
  video: { title: string; lead: string; play: string; label: string; choose: string }
  install: {
    title: string
    lead: string
    card: string
    copy: string
    copied: string
    copyFailed: string
    /** The prompt is `${before} ${url}${after}`, the same text as the README's. */
    prompt: { before: string; after: string }
    alt: string
    altDmg: string
    altServer: string
  }
  open: { title: string; lead: string; rows: { name: string; body: string }[]; star: string; issue: string; plugin: string }
  final: { title: string; agent: string }
  footer: {
    tagline: string
    product: string
    download: string
    android: string
    iphone: string
    changelog: string
    phone: string
    computers: string
    docs: string
    start: string
    concepts: string
    architecture: string
    plugin: string
    review: string
    parallel: string
    community: string
    issues: string
    contributing: string
    other: string
    privacy: string
    license: string
  }
}

export const homeCopy: Record<HomeLocale, HomeCopy> = {
  en: {
    lang: 'en',
    skip: 'Skip to content',
    nav: {
      label: 'Main',
      home: 'Loop Now, home',
      features: 'Features',
      install: 'Install',
      docs: 'Docs',
      changelog: 'Changelog',
      other: '中文',
      otherLabel: '简体中文',
      github: 'GitHub',
      computers: 'My computers'
    },
    hero: {
      title: ['Your coding agents,', 'one workspace.'],
      lead: 'Claude Code, Codex, Antigravity, Grok and Pi work as one team on your own computer, with your own logins. Check on them from your phone.',
      download: 'Download for Mac',
      tryDemo: 'Try it in your browser',
      phone: 'Get the phone app',
      star: 'Star on GitHub',
      meta: 'macOS on Apple silicon · server for macOS / Linux',
      latest: 'Latest release'
    },
    agents: {
      title: 'Bring the agents you already pay for.',
      lead: "Loop Now doesn't sell models. It runs the CLIs on your computer, signed in as you.",
      points: [
        'Hand a conversation to a different agent whenever you like.',
        'Change models without a restart. Background work keeps going.',
        'Any command that speaks ACP can join too.'
      ],
      names: ['Claude Code', 'Codex', 'Antigravity', 'Grok', 'Pi'],
      label: 'Runs these coding agents'
    },
    console: {
      title: 'Talk to one. Follow them all.',
      lead: 'Conversations, tasks and approvals sit in one console on your computer.',
      label: 'Console pictures',
      demo: 'Open the demo console',
      tabs: [
        {
          id: 'hero',
          name: 'Conversation',
          alt: "The Loop Now console: an agent's reply with a saved plan file, a code patch and its run log"
        },
        {
          id: 'runner',
          name: 'Change agent',
          alt: 'Choosing who runs the next message: Claude Code, Codex, Grok, Antigravity or Pi, after a conversation moved from Claude Code to Codex'
        },
        {
          id: 'task',
          name: 'Task',
          alt: 'A task whose workflow splits into backend and web steps that run in parallel, then joins for integration and review'
        },
        { id: 'plugins', name: 'Plugins', alt: 'The plugin market in the console, with official plugins ready to install' }
      ]
    },
    tasks: {
      title: 'Hand over a big job and watch it move.',
      lead: 'The Manager shapes the workflow to the job. Steps that can run together do, failed checks go back, and it stops to ask you when the call is yours.',
      points: [
        'Each task works in its own git worktree; parallel steps get their own branches.',
        'Failed checks go back for rework, and the trail stays.',
        'See who is running and who is waiting for you.'
      ],
      alt: 'A 23-step task as a bundle of light. Three agents look into the job, you pick the approach, five branches build at the same time and one of them reworks its part. Four agents check the result, a problem sends the whole part back once, and after your go-ahead it ships and one agent keeps watching',
      job: 'Example: add live collaboration to a notes app',
      steps: {
        split: 'Break it down',
        code: 'Read the code',
        options: 'Compare options',
        feedback: 'Read feedback',
        plan: 'Plan',
        pick: 'Pick one',
        contract: 'Agree on the API',
        sync: 'Sync service',
        load: 'Load test',
        database: 'Database',
        upgrade: 'Try the upgrade',
        cursors: 'Live cursors',
        look: 'Check the look',
        mobile: 'Phone layout',
        guide: 'Write the guide',
        translate: 'Translate it',
        join: 'Merge branches',
        together: 'Edit together',
        offline: 'Go offline',
        security: 'Security',
        speed: 'Speed',
        verdict: 'Verdict',
        launch: 'Go-ahead',
        ship: 'Ship it',
        watch: 'Watch a day'
      },
      you: 'you',
      captions: [
        'First, break the job down',
        'Three look into it together',
        'Not sure? It stops and asks you',
        'Agree on how the parts fit',
        'Five branches build at once',
        'Load test failed: this branch reworks its part',
        'Five branches become one',
        'Four check it at the same time',
        'A problem turns up: the whole part goes back',
        'It ships when you say so',
        'Live now, and one keeps watching',
        '23 steps, 19 agents, 2 questions for you'
      ],
      asks: {
        pick: { question: 'Which way to sync edits?', options: ['CRDT', 'OT'] },
        launch: { question: 'All checks pass. Go live?', options: ['Go live', 'Not yet'] }
      },
      done: 'steps done',
      working: 'agents working'
    },
    phone: {
      title: 'Leave your desk. Keep them going.',
      lead: 'Scan a code and your phone is connected to your own computer.',
      points: [
        'Your computer gets its own address, reachable from anywhere.',
        "Approve an agent's request or answer its question from your phone."
      ],
      apps: {
        soon: "Use the Android app or your phone's browser. The iPhone app is on the way.",
        ready: "Use the Android or iPhone app, or your phone's browser."
      },
      android: 'Android app (APK)',
      iphone: 'iPhone (TestFlight)',
      note: 'The phone app works with Loop Now running on your computer, with Remote access on. Android asks once to allow installing from your browser.',
      alt: 'The console on a phone: an agent asks for approval to run a command',
      pair: { title: 'Scan to pair', address: 'your-mac.loop-now.app' }
    },
    video: {
      title: 'See it work in 80 seconds.',
      lead: 'One sentence becomes a task. Several agents start at once, and you can watch every review and rework.',
      play: 'Play the 80-second intro',
      label: '80-second introduction to Loop Now',
      choose: 'Video language'
    },
    install: {
      title: 'Let your agent install it.',
      lead: 'Paste this into Claude Code, Codex or another coding agent. It picks the right build for your computer, checks the download, starts it, and tells you where the console is.',
      card: 'Paste this to your agent',
      copy: 'Copy',
      copied: 'Copied',
      copyFailed: 'Select the text and copy it',
      prompt: {
        before: 'Read',
        after:
          '\nand follow the instructions to install Loop Now on this computer.\nAsk me before replacing anything or using sudo,\nand tell me what to click when macOS asks.'
      },
      alt: 'Prefer to do it yourself?',
      altDmg: 'Download for Mac (DMG)',
      altServer: 'Server bundle (macOS / Linux)'
    },
    open: {
      title: 'Source on GitHub, all of it.',
      lead: "The code is on GitHub. If it's useful to you, a star is the best support.",
      rows: [
        { name: 'License', body: 'MITNC-1.0 (MIT + NO CLAUDE). MIT terms for everyone except Anthropic — read it, change it, use it in your own projects.' },
        { name: 'Where it runs', body: 'Your computer. Conversations, files and logins stay there, and no keys go to anyone.' },
        {
          name: 'Plugins',
          body: 'Hook into events, approvals, accounts and notifications with one versioned package. The spec is public.'
        },
        { name: 'Made with', body: 'Loop Now. Its own agents build it, and your issues, pull requests and plugins are welcome.' }
      ],
      star: 'Star on GitHub',
      issue: 'Open an issue',
      plugin: 'Write a plugin'
    },
    final: { title: 'Put them to work.', agent: 'Let your agent install it' },
    footer: {
      tagline: 'A local, source-available workspace where your coding agents work as a team.',
      product: 'Product',
      download: 'Download for Mac',
      android: 'Android app',
      iphone: 'iPhone app',
      changelog: 'Changelog',
      phone: 'On your phone',
      computers: 'My computers',
      docs: 'Docs',
      start: 'Getting started',
      concepts: 'Concepts',
      architecture: 'Architecture',
      plugin: 'Write a plugin',
      review: 'Code review',
      parallel: 'Parallel work',
      community: 'Community',
      issues: 'Issues',
      contributing: 'Contributing',
      other: '中文',
      privacy: 'Privacy',
      license: 'MITNC-1.0 · Loop Now contributors'
    }
  },
  zh: {
    lang: 'zh-CN',
    skip: '跳到正文',
    nav: {
      label: '主导航',
      home: 'Loop Now 首页',
      features: '功能',
      install: '怎么装',
      docs: '文档',
      changelog: '更新记录',
      other: 'EN',
      otherLabel: 'EN English',
      github: 'GitHub',
      computers: '我的电脑'
    },
    hero: {
      title: ['你的编程 Agent，', '组队干活'],
      lead: 'Claude Code、Codex、Antigravity、Grok 和 Pi，在你自己的电脑上组成一个团队，用你自己的登录。人不在电脑前，用手机也能管。',
      download: '下载 Mac 版',
      tryDemo: '在浏览器里试试',
      phone: '装手机 App',
      star: '去 GitHub 点星',
      meta: 'macOS Apple 芯片 · 服务端支持 macOS / Linux',
      latest: '最新版本'
    },
    agents: {
      title: '用你已经付过钱的 Agent',
      lead: 'Loop Now 不卖模型。它用你电脑上装好的 CLI、用你自己的登录来跑。',
      points: ['同一段对话，随时换另一家接手。', '换模型不用重开，后台的活不会断。', '支持 ACP 的命令，也都能加进来。'],
      names: ['Claude Code', 'Codex', 'Antigravity', 'Grok', 'Pi'],
      label: '能用的编程 Agent'
    },
    console: {
      title: '跟一个说话，看整队干活',
      lead: '对话、任务和审批，都在你电脑上的同一个控制台里。',
      label: '控制台截图',
      demo: '打开演示控制台',
      tabs: [
        { id: 'hero', name: '对话', alt: 'Loop Now 控制台：Agent 的回复里有存好的计划文件、一段补丁和运行记录' },
        {
          id: 'runner',
          name: '换人接手',
          alt: '选下一条消息由谁来跑：Claude Code、Codex、Grok、Antigravity 或 Pi；这段对话已经从 Claude Code 交给了 Codex'
        },
        { id: 'task', name: '任务', alt: '一个任务的流程：后端和网页两步同时做，汇合后再集成、审查' },
        { id: 'plugins', name: '插件', alt: '控制台里的插件市场，官方插件可以直接安装' }
      ]
    },
    tasks: {
      title: '大活交出去，每一步都看得见',
      lead: 'Manager 照着这件活设计流程：能一起做的一起做，没过的打回去，该你拿主意的停下来问你。',
      points: [
        '每个任务在自己的 git worktree 里干，并行的几步各开一个分支。',
        '验证不过就打回去返工，过程都留着。',
        '谁在跑、谁在等你，一眼看清。'
      ],
      alt: '一个 23 步的任务，画成一束光：三个 Agent 分头摸底，你来选方案，五路同时开工，其中一路自己返工；四个 Agent 一起检查，查出问题后整段打回重来一次，你点头后上线，还有一个 Agent 接着盯',
      job: '例子：给笔记应用加上多人协作',
      steps: {
        split: '拆任务',
        code: '读现有代码',
        options: '比几种方案',
        feedback: '翻用户反馈',
        plan: '定方案',
        pick: '选方案',
        contract: '定接口',
        sync: '写同步服务',
        load: '压测',
        database: '改数据库',
        upgrade: '试升级',
        cursors: '做多人光标',
        look: '截图对比',
        mobile: '适配手机',
        guide: '写说明',
        translate: '翻成英文',
        join: '合到一起',
        together: '两人同时改',
        offline: '断网再连',
        security: '查安全',
        speed: '量速度',
        verdict: '汇总结论',
        launch: '点头上线',
        ship: '合并上线',
        watch: '盯一天'
      },
      you: '你',
      captions: [
        '先把活拆开',
        '三路一起摸底',
        '拿不准的，停下来问你',
        '先说好怎么对接',
        '五路同时开工',
        '没过压测，这一路自己返工',
        '五路合到一起',
        '四路一起检查',
        '查出问题，整段打回重来',
        '你点头，才上线',
        '上线以后，接着盯',
        '23 步，19 个 Agent，问了你 2 次'
      ],
      asks: {
        pick: { question: '实时同步用哪种方案？', options: ['CRDT', 'OT'] },
        launch: { question: '检查全过了，现在上线？', options: ['上线', '先放着'] }
      },
      done: '步已做完',
      working: '个 Agent 正在做'
    },
    phone: {
      title: '人离开电脑，活不用停',
      lead: '扫一下码，手机就连上你自己的电脑。',
      points: ['你的电脑有自己的地址，在哪都能打开。', 'Agent 要你批准、有问题问你，手机上就能答。'],
      apps: {
        soon: '用安卓 App 或手机浏览器都行；iPhone App 在路上。',
        ready: '用安卓 App、iPhone App 或手机浏览器都行。'
      },
      android: '安卓 App（APK）',
      iphone: 'iPhone（TestFlight）',
      note: '手机 App 要配合电脑上开着的 Loop Now，并打开“远程访问”。安卓第一次安装时会问一次：是否允许浏览器安装应用。',
      alt: '手机上的控制台：Agent 请你批准运行一条命令',
      pair: { title: '扫码配对', address: '你的电脑.loop-now.app' }
    },
    video: {
      title: '80 秒，看它怎么干活',
      lead: '从一句话开始，变成一个任务。几个 Agent 同时开工，中间的审查和返工你都看得见。',
      play: '播放 80 秒介绍视频',
      label: 'Loop Now 80 秒介绍视频',
      choose: '视频语言'
    },
    install: {
      title: '让 Agent 帮你装',
      lead: '把这段话发给 Claude Code、Codex 或别的编程 Agent。它会按你的电脑选版本、核对下载的文件、启动起来，再告诉你控制台的地址。',
      card: '发给你的 Agent',
      copy: '复制',
      copied: '已复制',
      copyFailed: '请选中文字后复制',
      prompt: {
        before: '阅读',
        after: '\n按里面的说明在这台电脑上安装 Loop Now。\n替换任何东西、或者要用 sudo 之前先问我；\nmacOS 弹出提示时，告诉我该点哪里。'
      },
      alt: '想自己装？',
      altDmg: '下载 Mac 版（DMG）',
      altServer: '服务端发行包（macOS / Linux）'
    },
    open: {
      title: '源码全部公开',
      lead: '代码都在 GitHub 上。觉得有用，点一颗星就是最大的支持。',
      rows: [
        { name: '许可', body: 'MITNC-1.0（MIT + NO CLAUDE）。除 Anthropic 外，谁都能按 MIT 条款随便看、随便改、用在自己的项目里。' },
        { name: '跑在哪', body: '你自己的电脑。对话、文件、登录都留在本机，不用把钥匙交给别人。' },
        { name: '插件', body: '事件、审批、账号、通知都能接，打成一个有版本的包。规范公开，自己写一个也不难。' },
        { name: '怎么做的', body: '就是用 Loop Now 做的。欢迎提问题、提 PR、写插件。' }
      ],
      star: '去 GitHub 点星',
      issue: '提问题',
      plugin: '写一个插件'
    },
    final: { title: '现在就开工', agent: '让 Agent 帮你装' },
    footer: {
      tagline: '源码公开、本机运行的工作台，让你的编程 Agent 组成一个团队一起干活。',
      product: '产品',
      download: '下载 Mac 版',
      android: '安卓 App',
      iphone: 'iPhone App',
      changelog: '更新记录',
      phone: '手机上用',
      computers: '我的电脑',
      docs: '文档',
      start: '快速开始',
      concepts: '概念',
      architecture: '架构',
      plugin: '写一个插件',
      review: '代码审查',
      parallel: '并行开发',
      community: '社区',
      issues: '提问题',
      contributing: '参与贡献',
      other: 'English',
      privacy: '隐私说明',
      license: 'MITNC-1.0 · Loop Now contributors'
    }
  }
}
