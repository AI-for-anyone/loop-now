import type { Schemas } from '@/api/client'

type Mode = Schemas['PermissionMode']
type Definition = Pick<Schemas['RuntimeDefinition'], 'capabilities'>

// The four modes (as T3), in the order they are offered: most careful first.
export const PERMISSION_MODES = ['supervised', 'accept_edits', 'auto', 'full'] as const satisfies readonly Mode[]

// The mode a runtime actually runs an Agent in: the Agent's own when the runtime has it, otherwise Supervised (never Full access).
export function effectiveMode(mode: Mode, runtime: Definition | undefined): Mode {
  if (!runtime || runtime.capabilities.permissionModes.includes(mode)) return mode
  return 'supervised'
}

// Whether the runtime decides by its own permission rules what to ask about in this mode (Grok, Antigravity, local ACP commands), so
// some commands and file changes go ahead without a request; never on Full access, where nothing is asked.
export function asksByOwnRules(mode: Mode, runtime: Definition | undefined): boolean {
  return runtime !== undefined && runtime.capabilities.permissionAsksByOwnRules && effectiveMode(mode, runtime) !== 'full'
}

// Why a runtime can't run an Agent as it is set up, or null when it can: it can't work in the folder the Agent was given (every runtime
// today can), or it would have to drop the Agent's permission mode to Full access (a runtime with no Supervised runs only on Full access;
// none today, Pi has every mode since 2026-12-02). The second goes away when the Agent switches to Full access.
export type RunBlock = 'working_directory' | 'full_access_only'

export function runBlock(agent: Pick<Schemas['Agent'], 'workingDirectory' | 'permissionMode'>, runtime: Definition): RunBlock | null {
  if (agent.workingDirectory && !runtime.capabilities.workingDirectory) return 'working_directory'
  if (agent.permissionMode !== 'full' && !runtime.capabilities.permissionModes.includes('supervised')) return 'full_access_only'
  return null
}

// Whether a runtime can run an Agent as it is set up (see runBlock).
export const canRunAgent = (agent: Pick<Schemas['Agent'], 'workingDirectory' | 'permissionMode'>, runtime: Definition): boolean => runBlock(agent, runtime) === null
