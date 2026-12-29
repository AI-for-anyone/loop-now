import type { Schemas } from '@/api/client'
import { t } from '@/i18n'
import { localizedText } from '@/lib/localized-text'

export type Command = Schemas['AgentCommand']
export type CommandGroup = Command['group']

// The menu's groups, in the order it shows them: Loop Now's own commands, the CLI's own commands, its Skills.
export const GROUP_ORDER: CommandGroup[] = ['platform', 'runtime', 'skill']

// /fast of an Agent on Codex: the console runs it (use-fast-command.ts), and it stands at the end of the CLI's own commands, where Codex
// has it in its terminal. A command of that name the CLI lists itself gives way.
export function withFast(commands: Command[]): Command[] {
  const fast: Command = { name: 'fast', group: 'runtime', invocation: '/fast', argumentHint: '[on | off]', origin: 'builtin', description: t.chat.commands.fast.description, available: true, unavailableReason: null }
  return [...commands.filter((command) => command.invocation !== fast.invocation), fast]
}

// What gets written into the input box on completion: the command's invocation from the server, /<name>, or $<name> for a Skill the
// CLI takes with a dollar sign (Codex).
export const commandText = (command: Command): string => command.invocation

// When the caret is still in the first word and that word starts with "/" or "$", return the word (the menu filters by it); otherwise
// null. Leading whitespace doesn't count.
export function slashToken(text: string, caret: number): string | null {
  if (!text.startsWith('/') && !text.startsWith('$')) return null
  const space = text.search(/\s/)
  const end = space === -1 ? text.length : space
  return caret <= end ? text.slice(0, end) : null
}

// A command's description (contract AgentCommand.description): for the CLI's commands it's the CLI's original text; Loop Now's commands
// have a Chinese and an English description, picked by UI language; an empty string when there is none.
export const commandDescription = (command: Command): string => (command.description === null ? '' : localizedText(command.description))

// Filter and sort by the typed word, across the groups. A command ranks 0 when its invocation starts with the word, 1 when its name
// starts with it (whichever of "/" or "$" was typed), 2 when its name or description contains it. Each group stays together under its
// header: the group with the best match comes first (ties in the fixed order: Loop Now, the CLI's commands, Skills), and within a
// group the better ranks come first, keeping the order the server gave within the same rank. So the first item is always a best match.
export function matchCommands(commands: Command[], token: string): Command[] {
  const typed = token.toLowerCase()
  const query = typed.slice(1)
  const rank = (command: Command) => {
    const name = command.name.toLowerCase()
    if (commandText(command).toLowerCase().startsWith(typed)) return 0
    if (name.startsWith(query)) return 1
    if (name.includes(query) || commandDescription(command).toLowerCase().includes(query)) return 2
    return null
  }
  const matched = commands
    .map((command, index) => ({ command, index, group: GROUP_ORDER.indexOf(command.group), rank: rank(command) }))
    .filter((item): item is { command: Command; index: number; group: number; rank: number } => item.rank !== null)
  const best = new Map<number, number>()
  for (const item of matched) best.set(item.group, Math.min(best.get(item.group) ?? item.rank, item.rank))
  return matched
    .sort((a, b) => best.get(a.group)! - best.get(b.group)! || a.group - b.group || a.rank - b.rank || a.index - b.index)
    .map((item) => item.command)
}

// Replace the first word with the command's invocation and leave the rest of the text alone; if no whitespace follows, add a space;
// the caret lands after the whitespace, ready for arguments.
export function applyCommand(text: string, command: Command): { text: string; caret: number } {
  const space = text.search(/\s/)
  const rest = space === -1 ? '' : text.slice(space)
  const head = commandText(command)
  return { text: rest ? head + rest : `${head} `, caret: head.length + 1 }
}
