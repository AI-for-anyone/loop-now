// A stand-in for the extension APIs, so popup.html renders fixture states outside an extension (store screenshots).
const params = new URLSearchParams(location.search)
const LANG = params.get('lang') === 'zh' ? 'zh_CN' : 'en'
const xhr = new XMLHttpRequest()
xhr.open('GET', `_locales/${LANG}/messages.json`, false)
xhr.send()
const MSGS = JSON.parse(xhr.responseText)
const zh = LANG === 'zh_CN'
const FIXTURE = {
  state: params.get('state') || 'connected',
  refusal: '',
  server: 'http://127.0.0.1:53157',
  source: params.get('state') === 'no-config' ? '' : 'nativeHost',
  tabs: params.get('state') === 'no-config' ? [] : [
    { tabId: 1, title: 'GitHub - AI-for-anyone/loop-now', url: 'https://github.com/AI-for-anyone/loop-now', label: { agent: zh ? '调研助手' : 'researcher' }, handed: false },
    { tabId: 2, title: zh ? 'Issues · AI-for-anyone/loop-now' : 'Issues · AI-for-anyone/loop-now', url: 'https://github.com/AI-for-anyone/loop-now/issues', label: { agent: zh ? '调研助手' : 'researcher' }, handed: false },
    { tabId: 3, title: zh ? 'Loop Now 文档 · 快速上手' : 'Getting started · Loop Now docs', url: 'https://ai-for-anyone.github.io/loop-now/guide/getting-started', label: { agent: zh ? '写作' : 'writer', task: 12 }, handed: false },
    { tabId: 4, title: zh ? '发布新版本 · 创作者中心' : 'New release · Creator studio', url: 'https://creator.example/publish', label: { agent: zh ? '发布员' : 'publisher' }, handed: true },
  ],
}
const AGENTS = [
  { agentId: 'a', name: zh ? '调研助手' : 'researcher', project: 'default', runtime: 'Claude Code' },
  { agentId: 'b', name: zh ? '发布员' : 'publisher', project: 'default', runtime: 'Codex' },
  { agentId: 'c', name: zh ? '写作' : 'writer', project: 'website', runtime: 'Antigravity' },
]
globalThis.chrome = {
  i18n: { getMessage: (k, subs = []) => subs.reduce((m, s, i) => m.replace('$' + (i + 1), s), MSGS[k]?.message ?? '') },
  runtime: { sendMessage: async (m) => (m.type === 'agents' ? { ...FIXTURE, agents: AGENTS } : FIXTURE) },
  tabs: { query: async () => [{ id: 99, url: 'https://news.example/today' }], create: async () => ({}) },
}
