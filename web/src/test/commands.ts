import type { Schemas } from '@/api/client'

type Command = Schemas['AgentCommand']

// Matches the server's platform command table (internal/server/conversation/console_commands.go):
// argument hint plus descriptions in both Chinese and English.
const specs: [string, string, string, string][] = [
  ['session', '', '查看当前会话、模型和进程状态', 'Show the current session, model, and process'],  // check-english: zh (command descriptions in both languages)
  ['new', '', '重开会话，保留页面里的对话历史', "Start a new session and keep the page's history"],  // check-english: zh (command descriptions in both languages)
  ['compact', '[instructions]', '压缩当前会话的上下文；instructions 是给这次压缩的附加说明，可省略', 'Compact the current context; instructions are optional guidance for this compaction'],  // check-english: zh (command descriptions in both languages)
  ['reload', '', '停止当前进程，下一条消息时重新加载', 'Stop the process; it reloads on the next message'],  // check-english: zh (command descriptions in both languages)
  ['copy', '', '复制最近一条有文字的成功回复', 'Copy the latest successful reply that has text'],  // check-english: zh (command descriptions in both languages)
  ['export', '[html|jsonl]', '导出当前会话，格式为 html（默认）或 jsonl', 'Export the current session as html (default) or jsonl'],  // check-english: zh (command descriptions in both languages)
  ['resume', '[session-id]', '不带 session-id 时列出可恢复的会话；带上完整的 session-id 时恢复那个会话', 'Without session-id, list resumable sessions; with a full session-id, resume that session'],  // check-english: zh (command descriptions in both languages)
]

// The 7 Loop Now commands at the start of GET /agents/{id}/commands (in the contract's fixed order). All available by default;
// overrides change them by command name, e.g. to mark one unavailable.
export function platformCommands(overrides: Partial<Record<string, Partial<Command>>> = {}): Command[] {
  return specs.map(([name, hint, zh, en]) => ({
    name,
    group: 'platform',
    invocation: `/${name}`,
    argumentHint: hint || null,
    origin: 'loop_now',
    description: { 'zh-CN': zh, 'en-US': en },
    available: true,
    unavailableReason: null,
    ...overrides[name],
  }))
}

// A command of the Agent's CLI (group runtime unless overridden): /<name>, always available, the description is the CLI's own text.
export function cliCommand(name: string, overrides: Partial<Command> = {}): Command {
  return { name, group: 'runtime', invocation: `/${name}`, argumentHint: null, origin: null, description: null, available: true, unavailableReason: null, ...overrides }
}

// A Skill of the Agent's CLI: /<name>, or $<name> with dollar.
export function cliSkill(name: string, overrides: Partial<Command> = {}, dollar = false): Command {
  return cliCommand(name, { group: 'skill', invocation: `${dollar ? '$' : '/'}${name}`, ...overrides })
}

// Command list (contract AgentCommandList): by default a Pi Agent whose Pi has never started, with only platform commands.
export function commandList(commands: Command[] = platformCommands(), overrides: Partial<Schemas['AgentCommandList']> = {}): Schemas['AgentCommandList'] {
  return { runtime: 'pi', capturedAt: null, commands, ...overrides }
}

// Claude Code Agent whose CLI has not run yet: /export and /resume are Pi's, so unavailable; /compact needs a session first; no CLI
// commands yet.
export const claudeCodeCommands = () =>
  platformCommands({
    compact: { available: false, unavailableReason: 'session_none' as const },
    ...Object.fromEntries(['export', 'resume'].map((name) => [name, { available: false, unavailableReason: 'runtime_unsupported' as const }])),
  })
export const claudeCodeList = () => commandList(claudeCodeCommands(), { runtime: 'claude-code' })
