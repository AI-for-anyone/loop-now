import { screen, within } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import { http, HttpResponse, type HttpHandler } from 'msw'
import { t } from '@/i18n'
import { routes } from '@/app/routes'
import type { Schemas } from '@/api/client'
import { agentsUrl, apiUrl, context, defaultAgentPath, defaultProject, makeAgent, makeMessagePage, makeStatus, platformAgentsUrl, toListItem } from './api'
import { emptySelections } from './project-credentials'
import { renderRoutes } from './render'
import { server } from './server'
import { sidebar } from './shell'

// Pi's providers, as the Pi on this computer lists them.
export const providers: Schemas['ModelProviderList'] = {
  providers: [
    { id: 'anthropic', name: null, runtime: 'pi', modelCount: 2 },
    { id: 'openai', name: null, runtime: 'pi', modelCount: 1 },
  ],
}

const model = (id: string, name: string): Schemas['Model'] => ({ id, name, reasoning: false, contextWindow: 1, maxTokens: 1, input: ['text'] })

// Pi's ChatGPT subscription provider, which has fast service tiers (features/agent-config/service-tier.ts).
export const codexProvider: Schemas['ModelProvider'] = { id: 'openai-codex', name: null, runtime: 'pi', modelCount: 1 }

// Local Claude Code: uses its own login on this machine; models are aliases, thinking levels low to max, no off.
export const claudeCodeProvider: Schemas['ModelProvider'] = { id: 'claude-code', name: 'Claude Code', runtime: 'claude-code', modelCount: 2 }
const claudeCodeModel = (id: string, name: string): Schemas['Model'] => ({ ...model(id, name), reasoning: true, thinkingLevels: ['low', 'medium', 'high', 'xhigh', 'max'], defaultThinkingLevel: 'medium' })
export const withClaudeCode: Schemas['ModelProviderList'] = { ...providers, providers: [...providers.providers, claudeCodeProvider] }

export const catalogHandlers = [
  http.get(apiUrl('/model-providers/claude-code/models'), () =>
    HttpResponse.json({ providerId: 'claude-code', models: [claudeCodeModel('sonnet', 'Claude Sonnet (latest)'), claudeCodeModel('opus', 'Claude Opus (latest)')] }),
  ),
  http.get(apiUrl('/model-providers'), () => HttpResponse.json(providers)),
  http.get(apiUrl('/model-providers/anthropic/models'), () =>
    HttpResponse.json({ providerId: 'anthropic', models: [model('claude-sonnet-5-5', 'Claude Sonnet 5.5'), model('claude-haiku-5-5', 'Claude Haiku 5.5')] }),
  ),
  http.get(apiUrl('/model-providers/openai/models'), () => HttpResponse.json({ providerId: 'openai', models: [model('gpt-x', 'GPT X')] })),
]

export const ghTemplate: Schemas['CliTemplate'] = {
  name: 'gh',
  version: '2.100.0',
  fields: [{ name: 'token', label: 'Access token', type: 'secret', required: true }],
  injection: 'env',
  install: { status: 'installed' },
  warnings: [],
}

export const larkTemplate: Schemas['CliTemplate'] = {
  name: 'lark-cli',
  version: '1.0.94',
  fields: [
    { name: 'appId', label: 'App ID', type: 'string', required: true },
    { name: 'appSecret', label: 'App Secret', type: 'secret', required: true },
    { name: 'brand', label: 'Brand', type: 'enum', options: ['feishu', 'lark'], default: 'feishu', required: true },
  ],
  injection: 'files',
  install: { status: 'not_installed' },
  warnings: [{ code: 'host_keychain_risk', message: 'keychain' }],
}

export function credentialMeta(overrides: Partial<Schemas['CredentialMeta']> = {}): Schemas['CredentialMeta'] {
  return { status: 'set', updatedAt: '2026-10-12T08:00:00Z', fieldNames: [], envNames: [], filePaths: [], warnings: [], ...overrides }
}

interface ConfigSetup {
  agent?: Schemas['Agent']
  status?: Partial<Schemas['AgentStatus']>
  handlers?: HttpHandler[]
  agentSkills?: Schemas['AgentSkillSummary'][]
  library?: Schemas['SkillTemplateSummary'][]
  templates?: Schemas['CliTemplate'][]
  limits?: Partial<Schemas['Limits']>
}

// Leaves the Agent for its project's page. Its config is open beside the conversation, so nothing within the Agent leaves it.
export const leaveAgent = (user: UserEvent) => user.click(within(sidebar()).getByRole('link', { name: defaultProject.name }))

export async function renderConfig(setup: ConfigSetup = {}) {
  const agent = setup.agent ?? makeAgent()
  server.use(
    ...(setup.handlers ?? []),
    http.get(apiUrl('/context'), () => HttpResponse.json({ ...context, limits: { ...context.limits, ...setup.limits } })),
    http.get(agentsUrl, () => HttpResponse.json({ agents: agent.scope === 'project' ? [toListItem(agent)] : [] })),
    http.get(platformAgentsUrl, () => HttpResponse.json({ agents: agent.scope === 'platform' ? [toListItem(agent)] : [] })),
    http.get(apiUrl(`/agents/${agent.id}/credential-selections`), () => HttpResponse.json(emptySelections(agent))),
    http.get(apiUrl(`/agents/${agent.id}`), () => HttpResponse.json(agent)),
    http.get(apiUrl(`/agents/${agent.id}/status`), () => HttpResponse.json(makeStatus(agent.id, setup.status))),
    http.get(apiUrl(`/agents/${agent.id}/skills`), () => HttpResponse.json({ skills: setup.agentSkills ?? [] })),
    http.get(apiUrl(`/agents/${agent.id}/messages`), () => HttpResponse.json(makeMessagePage([]))),
    http.get(apiUrl('/skills'), () => HttpResponse.json({ skills: setup.library ?? [] })),
    http.get(apiUrl('/cli-templates'), () => HttpResponse.json({ templates: setup.templates ?? [ghTemplate, larkTemplate] })),
    ...catalogHandlers,
  )
  const user = userEvent.setup()
  const result = renderRoutes(routes, agent.scope === 'platform' ? `/platform/agents/${agent.id}/config` : defaultAgentPath(agent.id, 'config'))
  await screen.findByRole('region', { name: t.config.basic.title })
  return { ...result, agent, user }
}
