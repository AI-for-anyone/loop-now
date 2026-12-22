import type { Schemas } from '@/api/client'
import { runtimeLookup } from '@/lib/runtime'

const checkedAt = '2026-11-11T08:00:00Z'

// Fixture for GET /runtimes: pi and claude-code are installed and logged in by default, and tests override this as needed.
export function runtimeStatus(id: Schemas['AgentRuntime'], overrides: Partial<Schemas['RuntimeStatus']> = {}): Schemas['RuntimeStatus'] {
  return id === 'pi'
    ? { id, available: true, version: '1.5.2', binaryPath: '/usr/local/bin/pi', unavailableReason: null, login: { state: 'logged_in', authMethod: null, subscriptionType: null }, checkedAt, ...overrides }
    : { id, available: true, version: '2.1.0', binaryPath: '/usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js', unavailableReason: null, login: { state: 'logged_in', authMethod: 'claude.ai', subscriptionType: 'max' }, checkedAt, ...overrides }
}

export function runtimeList(claudeCode: Partial<Schemas['RuntimeStatus']> = {}, pi: Partial<Schemas['RuntimeStatus']> = {}): Schemas['RuntimeList'] {
  return { runtimes: [runtimeStatus('pi', pi), runtimeStatus('claude-code', claudeCode)] }
}

// Default fixture for GET /runtime-quotas: empty list so existing tests do not depend on quota figures unless they override it.
export function runtimeQuotaList(quotas: Schemas['RuntimeQuota'][] = []): Schemas['RuntimeQuotaList'] {
  return { quotas }
}

// Fixture for GET /runtime-definitions: the two runtimes as the server defines them. Pi is a CLI on this computer like Claude Code, with
// its own login; it runs every model provider no other runtime lists (isDefault).
export function runtimeDefinitions(): Schemas['RuntimeDefinitionList'] {
  return {
    runtimes: [
      { id: 'pi', name: 'Pi', providers: [], isDefault: true, capabilities: { realHome: false, nativeCommands: true, stopEndsBackgroundTasks: false, permissionModes: ['supervised', 'accept_edits', 'auto', 'full'], permissionAsksByOwnRules: false, workingDirectory: true, localConfig: true, chrome: true }, minVersion: '1.5.1', setup: { install: 'curl -fsSL https://pi.dev/install.sh | sh', login: 'pi auth login <provider>', docsUrl: 'https://pi.dev' }, acpCommandId: null },
      { id: 'claude-code', name: 'Claude Code', providers: ['claude-code'], isDefault: false, capabilities: { realHome: true, nativeCommands: true, stopEndsBackgroundTasks: false, permissionModes: ['supervised', 'accept_edits', 'auto', 'full'], permissionAsksByOwnRules: false, workingDirectory: true, localConfig: true, chrome: true }, minVersion: null, setup: { install: 'curl -fsSL https://claude.ai/install.sh | bash', login: 'claude', docsUrl: 'https://docs.anthropic.com/en/docs/claude-code/setup' }, acpCommandId: null },
    ],
  }
}

// GET /runtime-definitions with a runtime that runs only in Full access, as Pi did before 2026-12-02: the console greys a runtime that
// can't keep the Agent's permission mode and offers to switch to Full access with it, whichever runtime that is.
export const withFullOnlyPi = (): Schemas['RuntimeDefinitionList'] => ({
  runtimes: runtimeDefinitions().runtimes.map((r) => (r.id === 'pi' ? { ...r, capabilities: { ...r.capabilities, permissionModes: ['full'] } } : r)),
})

// Runtime names as the default definitions give them, for building run log steps in tests.
export const runtimeName = runtimeLookup(runtimeDefinitions().runtimes).name

// Codex as the server defines it once its driver lands (CODEX-DESIGN.md): a CLI on this computer with its own login, no commands of its
// own, and a lowest supported version.
export const codexDefinition: Schemas['RuntimeDefinition'] = {
  id: 'codex',
  name: 'Codex',
  providers: ['codex-cli'],
  isDefault: false,
  capabilities: { realHome: false, nativeCommands: true, stopEndsBackgroundTasks: false, permissionModes: ['supervised', 'accept_edits', 'auto', 'full'], permissionAsksByOwnRules: false, workingDirectory: true, localConfig: true, chrome: true },
  minVersion: '0.167.0',
  acpCommandId: null,
  setup: { install: 'npm install -g @openai/codex', login: 'codex login', docsUrl: 'https://developers.openai.com/codex/cli' },
}

// GET /runtime-definitions with Codex as well.
export const withCodex = (): Schemas['RuntimeDefinitionList'] => ({ runtimes: [...runtimeDefinitions().runtimes, codexDefinition] })

// The status of Codex on this computer: installed, logged in with a ChatGPT account, unless overridden.
export function codexStatus(overrides: Partial<Schemas['RuntimeStatus']> = {}): Schemas['RuntimeStatus'] {
  return { id: 'codex', available: true, version: '0.170.0', binaryPath: '/usr/local/bin/codex', unavailableReason: null, login: { state: 'logged_in', authMethod: 'chatgpt', subscriptionType: null }, checkedAt, ...overrides }
}

// Grok and Antigravity as the server defines them (ACP-DESIGN.md): CLIs on this computer with their own login and the real home, and no
// commands of their own. Stopping a Grok reply ends its process, and with it the background tasks. Both offer every
// permission mode but decide by their own rules what to ask about; they work in a folder the person picks and always run with the
// person's own login and settings, so the local configuration switch changes nothing for them.
const acp = (id: 'grok' | 'antigravity', name: string, binary: string, permissionModes: Schemas['PermissionMode'][], stopEndsBackgroundTasks = false): Schemas['RuntimeDefinition'] => ({
  id,
  name,
  providers: [`${id}-cli`],
  isDefault: false,
  capabilities: { realHome: true, nativeCommands: true, stopEndsBackgroundTasks, permissionModes, permissionAsksByOwnRules: true, workingDirectory: true, localConfig: false, chrome: true },
  minVersion: null,
  setup: { install: null, login: binary, docsUrl: null },
  acpCommandId: null,
})
export const grokDefinition = acp('grok', 'Grok', 'grok', ['supervised', 'accept_edits', 'auto', 'full'], true)
export const antigravityDefinition = acp('antigravity', 'Antigravity', 'agy', ['supervised', 'accept_edits', 'auto', 'full'])

// GET /runtime-definitions with every runtime the console knows.
export const withAllRuntimes = (): Schemas['RuntimeDefinitionList'] => ({ runtimes: [...withCodex().runtimes, grokDefinition, antigravityDefinition] })

export function acpStatus(id: 'grok' | 'antigravity', overrides: Partial<Schemas['RuntimeStatus']> = {}): Schemas['RuntimeStatus'] {
  return { id, available: true, version: id === 'grok' ? '1.0.88' : '1.5.14', binaryPath: id === 'grok' ? '/usr/local/bin/grok' : '/usr/local/bin/agy', unavailableReason: null, login: { state: 'logged_in', authMethod: null, subscriptionType: null }, checkedAt, ...overrides }
}

// A local ACP command a person added (contract AcpCommand): its runtime and model provider are both acp-<command id>, it uses the
// program's own login, and its one model is the program's default, with no thinking level to choose and no images.
export const acpCommandId = '7a0c4e2b-5d1f-4e8a-9b3c-2f6d8e1a4c05'
export const acpRuntimeId = `acp-${acpCommandId}`
export const acpCommandDefinition = (commandId = acpCommandId, name = 'Hermes'): Schemas['RuntimeDefinition'] => ({
  id: `acp-${commandId}`,
  name,
  providers: [`acp-${commandId}`],
  isDefault: false,
  capabilities: { realHome: true, nativeCommands: true, stopEndsBackgroundTasks: false, permissionModes: ['supervised', 'full'], permissionAsksByOwnRules: true, workingDirectory: true, localConfig: false, chrome: true },
  minVersion: null,
  setup: null,
  acpCommandId: commandId,
})
export function acpCommandStatus(commandId = acpCommandId, overrides: Partial<Schemas['RuntimeStatus']> = {}): Schemas['RuntimeStatus'] {
  return { id: `acp-${commandId}`, available: true, version: null, binaryPath: '/usr/local/bin/hermes', unavailableReason: null, login: { state: 'unknown', authMethod: null, subscriptionType: null }, checkedAt, ...overrides }
}
export const acpDefaultModel: Schemas['Model'] = { id: 'default', name: 'Default model', reasoning: false, thinkingLevels: ['off'], defaultThinkingLevel: 'off', contextWindow: 0, maxTokens: 0, input: ['text'] }
export function acpCommand(overrides: Partial<Schemas['AcpCommand']> = {}): Schemas['AcpCommand'] {
  const id = overrides.id ?? acpCommandId
  return { id, runtime: `acp-${id}`, name: 'Hermes', command: 'hermes', args: ['acp', '--stdio'], envNames: ['HERMES_API_KEY'], createdAt: checkedAt, updatedAt: checkedAt, ...overrides }
}
