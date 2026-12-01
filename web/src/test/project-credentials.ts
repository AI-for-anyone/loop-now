import { http, HttpResponse } from 'msw'
import type { Schemas } from '@/api/client'
import { apiUrl, defaultProject, unknownEndpointBody } from './api'

// Existing fixtures have no verified OAuth identity. Keep both generated null
// branches so CLI/name overrides cannot accidentally imply another identity.
export type AccountWithoutGitHubIdentity = Extract<Schemas['ProjectCredentialAccount'], { githubIdentity?: null; larkIdentity?: null }>
export function projectAccount(overrides: Partial<AccountWithoutGitHubIdentity> = {}): AccountWithoutGitHubIdentity {
  return { id: '10000000-0000-7000-8000-000000000001', projectId: defaultProject.id, purpose: 'cli', cli: 'gh', name: 'Project account A', accountLabel: null, revision: 1, currentVersionId: '20000000-0000-7000-8000-000000000001', authMethod: null, status: 'saved', template: null, createdAt: '2026-10-15T01:00:00Z', updatedAt: '2026-10-15T01:00:00Z', deletedAt: null, ...overrides }
}
export function emptySelections(agent: Schemas['Agent']): Schemas['CredentialSelections'] {
  return { agentId: agent.id, projectId: agent.projectId!, configVersion: agent.configVersion, credentialsRevision: 1, selections: [
    ...agent.clis.filter(cli => cli.hasTemplate).map(cli => ({ purpose: 'cli' as const, cli: cli.name, mode: 'automatic' as const, selectedAccountId: null, resolvedAccountId: null, resolvedVersionId: null, status: 'not_configured' as const, candidates: [] })),
  ] }
}
// Test environment only: an empty list by default, and specific scenarios override
// it with server.use; never used in the product or in real app-driven runs.
export const emptyProjectCredentialHandlers = [
  // Unrelated credential fixtures predate the optional verification interface.
  // Tests exercising verification override this exact old-router response.
  http.get(apiUrl('/projects/:projectId/credential-accounts/:accountId/verification-operations'), () => HttpResponse.json(unknownEndpointBody(), { status: 404 })),
  http.get(apiUrl('/projects/:projectId/credential-accounts'), ({ params }) => HttpResponse.json({ projectId: params.projectId, credentialsRevision: 1, accounts: [] })),
]
