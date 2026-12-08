// Text of the home page, one table per language. Keys match on both sides; HomePage.vue renders whichever table the page
// asks for. Fragments that the page styles differently (the yellow highlight, Latin words in the Chinese display face)
// are separate fields rather than markup inside strings.

export type HomeLocale = 'en' | 'zh'

export interface HomeCopy {
  lang: string
  nav: {
    label: string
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
    kicker: string
    /** Headline lines; `lat` marks a line set in the Latin display face, the last line gets the highlight. */
    title: { text: string; lat?: boolean }[]
    sub: { strong: string; rest: string }
    download: string
    star: string
    /** The demo console at /demo/ (sample data, nothing runs). */
    tryDemo: string
    meta: string
    latest: string
    shotAlt: string
    stamp: { big: string; small: string; tag: string }
    sticker: [string, string]
  }
  band: { label: string; items: string[] }
  video: {
    kicker: string
    title: [string, string]
    titleLat?: string
    lead: string
    play: string
    label: string
    choose: string
  }
  install: {
    kicker: string
    title: { before: string; lat?: string; after: string }
    lead: string
    steps: [string, string, string]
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
  features: {
    kicker: string
    title: string
    rows: {
      id: string
      title: { before: string; mark: string; after: string; lat?: string }
      lead: string
      /** The phone row has two; its last point comes from apps.point, which depends on the iPhone app. */
      points: string[]
      alt: string
    }[]
    runtimes: string[]
    pair: { title: string; address: string }
    approval: { kicker: string; title: string; allow: string; deny: string }
  }
  oss: {
    big: string
    small: string
    lead: string
    star: string
    issue: string
    cards: { kicker: string; title: string; body: string }[]
  }
  /** The phone apps: downloads beside the Mac one (hero, the phone row, the closing section) and the line under them. */
  apps: {
    android: string
    /** Shown only once the iPhone app has a public link (iphoneAppUrl in site.ts). */
    iphone: string
    note: string
    /** The phone row's last point: while the iPhone app is on the way, and once it can be downloaded. */
    point: { soon: string; ready: string }
  }
  final: { kicker: string; title: string; download: string; agent: string }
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
    community: string
    github: string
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
    nav: {
      label: 'Main',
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
      kicker: 'OPEN SOURCE · RUNS LOCALLY · APACHE 2.0',
      title: [{ text: 'Your coding' }, { text: 'agents,' }, { text: 'one workspace.' }],
      sub: {
        strong: 'Claude Code, Codex, Antigravity, Grok and Pi',
        rest: ' working as one team. On your own computer, with your own logins, and reachable from your phone.'
      },
      download: 'Download for Mac',
      star: 'Star on GitHub',
      tryDemo: 'Try it in your browser',
      meta: 'macOS on Apple silicon · server for macOS / Linux',
      latest: 'Latest release',
      shotAlt: "The Loop Now console: an agent's reply with a saved plan file, a code patch and its run log",
      stamp: { big: '100%', small: 'open source', tag: 'APACHE 2.0' },
      sticker: ['Pick it up', 'on your phone']
    },
    band: {
      label: 'Runs these coding agents',
      items: ['CLAUDE CODE', 'CODEX', 'ANTIGRAVITY', 'GROK', 'PI', 'ANY ACP COMMAND']
    },
    video: {
      kicker: '80 SECONDS',
      title: ['See it', 'work'],
      lead: 'Start with one sentence. The Manager turns it into a task, several agents start at once, and you can watch every review and rework.',
      play: 'Play the 80-second intro',
      label: '80-second introduction to Loop Now',
      choose: 'Video language'
    },
    install: {
      kicker: 'THE FASTEST WAY IN',
      title: { before: 'Let your agent', after: 'install it' },
      lead: 'Already using Claude Code, Codex or another coding agent? Paste this into it. It picks the right build for your computer, checks the download, starts it, and tells you where the console is.',
      steps: ['Copy this', 'Paste it to your agent', "It tells you when it's up"],
      card: 'Paste this to your agent',
      copy: 'Copy',
      copied: 'Copied',
      copyFailed: 'Select the text and copy it',
      prompt: {
        before: 'Read',
        after:
          '\nand follow the instructions to install Loop Now on this computer.\nAsk me before replacing anything or using sudo,\nand tell me what to click when macOS asks.'
      },
      alt: 'Prefer to do it yourself:',
      altDmg: 'Download for Mac (DMG)',
      altServer: 'Server bundle (macOS / Linux)'
    },
    features: {
      kicker: 'WHAT YOU GET',
      title: 'Four things, plainly',
      rows: [
        {
          id: 'agents',
          title: { before: 'Bring the agents you ', mark: 'already pay for', after: '' },
          lead: "Loop Now doesn't sell models. It runs the CLIs you already have, with your own logins.",
          points: [
            'Claude Code, Codex, Antigravity, Grok, Pi, and any ACP command',
            'Hand a conversation to another one at any point',
            'Switch models without a restart; background work keeps going'
          ],
          alt: 'Choosing who runs the next message: Claude Code, Codex, Grok, Antigravity or Pi, after a conversation moved from Claude Code to Codex'
        },
        {
          id: 'tasks',
          title: { before: 'Tasks you can ', mark: 'watch', after: '' },
          lead: 'Hand a big job to the Manager. It writes the workflow and runs it step by step, or several steps at once.',
          points: [
            'Each task works in its own git worktree; parallel steps get their own branches',
            'Failed checks go back for rework, and the trail stays',
            'See who is running and who is waiting for you'
          ],
          alt: 'A task whose workflow splits into backend and web steps that run in parallel, then joins for integration and review'
        },
        {
          id: 'phone',
          title: { before: 'Pick it up ', mark: 'on your phone', after: '' },
          lead: 'Away from your desk? Scan a code and your phone is connected to your own computer.',
          points: [
            'Your computer gets its own address, reachable from anywhere',
            "Approve an agent's request or answer its question from your phone"
          ],
          alt: 'The console on a phone: an agent asks for approval to run a command'
        },
        {
          id: 'plugins',
          title: { before: 'Built to ', mark: 'extend', after: '' },
          lead: "Plugins hook into the platform itself, not just one agent's toolbox.",
          points: [
            'Events, approvals, accounts, notifications',
            'One versioned package that installs and removes cleanly',
            'The spec is public; writing your own is not hard'
          ],
          alt: 'The plugin market in the console, with official plugins ready to install'
        }
      ],
      runtimes: ['Claude Code', 'Codex', 'Antigravity', 'Grok', 'Pi'],
      pair: { title: 'Scan to pair', address: 'https://your-mac.loop-now.app' },
      approval: { kicker: 'WAITING FOR YOU', title: 'reviewer wants to run a command', allow: 'Approve', deny: 'Reject' }
    },
    oss: {
      big: '100%',
      small: 'open source',
      lead: "All the code is on GitHub. If it's useful to you, a star is the best support.",
      star: 'Star on GitHub',
      issue: 'Open an issue',
      cards: [
        { kicker: 'LICENSE', title: 'Apache 2.0', body: 'Read it, change it, use it in your own projects.' },
        {
          kicker: 'LOCAL-FIRST',
          title: 'Runs on your computer',
          body: 'Conversations, files and logins stay on your machine. No keys handed to anyone.'
        },
        {
          kicker: 'CONTRIBUTE',
          title: 'Build it with us',
          body: 'Issues, PRs, plugins. Loop Now is itself built with Loop Now.'
        }
      ]
    },
    apps: {
      android: 'Android app (APK)',
      iphone: 'iPhone (TestFlight)',
      note: 'The phone app works with Loop Now running on your computer, with Remote access on. Android asks once to allow installing from your browser.',
      point: {
        soon: "Use the Android app or your phone's browser; the iPhone app is on the way",
        ready: "Use the Android or iPhone app, or your phone's browser"
      }
    },
    final: {
      kicker: 'FREE · OPEN SOURCE',
      title: 'Put them to work',
      download: 'Download for Mac',
      agent: 'Let your agent install it'
    },
    footer: {
      tagline: 'A local, open-source workspace where your coding agents work as a team.',
      product: 'PRODUCT',
      download: 'Download',
      android: 'Android app',
      iphone: 'iPhone app',
      changelog: 'Changelog',
      phone: 'On your phone',
      computers: 'My computers',
      docs: 'DOCS',
      start: 'Getting started',
      concepts: 'Concepts',
      architecture: 'Architecture',
      plugin: 'Write a plugin',
      community: 'COMMUNITY',
      github: 'GitHub',
      issues: 'Issues',
      contributing: 'Contributing',
      other: '中文',
      privacy: 'Privacy',
      license: 'Apache 2.0 · Loop Now contributors'
    }
  },
  zh: {
    lang: 'zh-CN',
    nav: {
      label: '主导航',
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
      kicker: '开源 · 本机运行 · APACHE 2.0',
      title: [{ text: '你的编程' }, { text: 'Agent，', lat: true }, { text: '组队干活' }],
      sub: {
        strong: 'Claude Code、Codex、Antigravity、Grok 和 Pi',
        rest: '，放进同一个工作台。跑在你自己的电脑上，用你自己的登录，手机上也能接着干。'
      },
      download: '下载 Mac 版',
      star: '去 GitHub 点星',
      tryDemo: '在浏览器里试试',
      meta: 'macOS Apple 芯片 · 服务端支持 macOS / Linux',
      latest: '最新版本',
      shotAlt: 'Loop Now 控制台：Agent 的回复里有存好的计划文件、一段补丁和运行记录',
      stamp: { big: '100%', small: '开源', tag: 'APACHE 2.0' },
      sticker: ['手机扫码', '接着干活']
    },
    band: {
      label: '能用的编程 Agent',
      items: ['CLAUDE CODE', 'CODEX', 'ANTIGRAVITY', 'GROK', 'PI', '任何 ACP 命令']
    },
    video: {
      kicker: '80 秒',
      title: ['先看它', '怎么干活'],
      lead: '从一句话开始：Manager 把活拆成任务，几个 Agent 同时开工，中间的审查和返工你都看得见。',
      play: '播放 80 秒介绍视频',
      label: 'Loop Now 80 秒介绍视频',
      choose: '视频语言'
    },
    install: {
      kicker: '最快的装法',
      title: { before: '让 ', lat: 'Agent', after: '帮你装' },
      lead: '已经在用 Claude Code、Codex 或别的编程 Agent？把这段话发给它。它会按你的电脑选版本、核对下载的文件、启动起来，再告诉你控制台的地址。',
      steps: ['复制这段话', '发给你的 Agent', '它装好叫你'],
      card: '发给你的 Agent',
      copy: '复制',
      copied: '已复制',
      copyFailed: '请选中文字后复制',
      prompt: {
        before: '阅读',
        after: ' ，\n按里面的说明在这台电脑上安装 Loop Now。\n替换任何东西、或者要用 sudo 之前先问我；\nmacOS 弹出提示时，告诉我该点哪里。'
      },
      alt: '想自己装：',
      altDmg: '下载 Mac 版（DMG）',
      altServer: '服务端发行包（macOS / Linux）'
    },
    features: {
      kicker: '拿它做什么',
      title: '四件事，一次讲清',
      rows: [
        {
          id: 'agents',
          title: { before: '用你', mark: '已经付过钱', after: '的 ', lat: 'Agent' },
          lead: 'Loop Now 不卖模型。它用你已经装好的 CLI、用你自己的登录来跑。',
          points: [
            'Claude Code、Codex、Antigravity、Grok、Pi，还有任何 ACP 命令',
            '同一段对话，随时换另一家接手',
            '换模型不用重开，后台的活不会断'
          ],
          alt: '选下一条消息由谁来跑：Claude Code、Codex、Grok、Antigravity 或 Pi；这段对话已经从 Claude Code 交给了 Codex'
        },
        {
          id: 'tasks',
          title: { before: '', mark: '看得见', after: '的任务' },
          lead: '把一件大事交给 Manager，它写好流程，一步一步做，也能几步同时做。',
          points: [
            '每个任务在自己的 git worktree 里干，并行的几步各开一个分支',
            '验证不过就打回去返工，过程都留着',
            '谁在跑、谁在等你，一眼看清'
          ],
          alt: '一个任务的流程：后端和网页两步同时做，汇合后再集成、审查'
        },
        {
          id: 'phone',
          title: { before: '', mark: '手机上', after: '接着干' },
          lead: '离开电脑也不耽误：扫一下码，手机就连上你自己的电脑。',
          points: [
            '你的电脑有自己的地址，在哪都能打开',
            'Agent 要你批准、有问题问你，手机上就能答'
          ],
          alt: '手机上的控制台：Agent 请你批准运行一条命令'
        },
        {
          id: 'plugins',
          title: { before: '想接什么', mark: '接什么', after: '' },
          lead: '插件接进平台本身，不是只给某个 Agent 加一个工具。',
          points: ['事件、审批、账号、通知都能接', '打成一个有版本的包，装和卸都干净', '规范公开，自己写一个也不难'],
          alt: '控制台里的插件市场，官方插件可以直接安装'
        }
      ],
      runtimes: ['Claude Code', 'Codex', 'Antigravity', 'Grok', 'Pi'],
      pair: { title: '扫码配对', address: 'https://你的电脑.loop-now.app' },
      approval: { kicker: '等你批准', title: 'reviewer 想运行一条命令', allow: '批准', deny: '拒绝' }
    },
    oss: {
      big: '100%',
      small: '开源',
      lead: '代码全在 GitHub 上。觉得有用，点一颗星就是最大的支持。',
      star: '去 GitHub 点星',
      issue: '提问题',
      cards: [
        { kicker: 'LICENSE', title: 'Apache 2.0', body: '随便看、随便改、随便用在自己的项目里。' },
        { kicker: 'LOCAL-FIRST', title: '跑在你的电脑上', body: '对话、文件、登录都留在本机，不用把钥匙交给别人。' },
        { kicker: 'CONTRIBUTE', title: '欢迎一起做', body: '提问题、提 PR、写插件。Loop Now 自己就是用 Loop Now 做出来的。' }
      ]
    },
    apps: {
      android: '安卓 App（APK）',
      iphone: 'iPhone（TestFlight）',
      note: '手机 App 要配合电脑上开着的 Loop Now，并打开“远程访问”。安卓第一次安装时会问一次：是否允许浏览器安装应用。',
      point: {
        soon: '用安卓 App 或手机浏览器都行；iPhone App 在路上',
        ready: '用安卓 App、iPhone App 或手机浏览器都行'
      }
    },
    final: {
      kicker: '免费 · 开源',
      title: '现在就开工',
      download: '下载 Mac 版',
      agent: '让 Agent 帮你装'
    },
    footer: {
      tagline: '开源、本机运行的工作台，让你的编程 Agent 组成一个团队一起干活。',
      product: '产品',
      download: '下载',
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
      community: '社区',
      github: 'GitHub',
      issues: '提问题',
      contributing: '参与贡献',
      other: 'English',
      privacy: '隐私说明',
      license: 'Apache 2.0 · Loop Now contributors'
    }
  }
}
