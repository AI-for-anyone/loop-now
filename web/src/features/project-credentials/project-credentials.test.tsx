import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Schemas } from '@/api/client'
import { credentialKeys } from '@/api/project-credentials'
import { apiUrl, defaultProject, errorBody, makeAgent } from '@/test/api'
import { emptySelections, projectAccount } from '@/test/project-credentials'
import { renderConfig, larkTemplate } from '@/test/config'
import { renderRoutes } from '@/test/render'
import { server } from '@/test/server'
import { DraftNavigationGuard } from '@/features/prompts/DraftNavigationGuard'
import { ProjectAccounts, ProjectCredentialSettings } from './ProjectAccounts'

afterEach(() => vi.restoreAllMocks())

// A CLI template with one secret field and no login flow of its own.
const npmTemplate: Schemas['CliTemplate'] = { name: 'npm', version: '10.9.0', fields: [{ name: 'token', label: 'Token', type: 'secret', required: true }], injection: 'env', install: { status: 'installed' }, warnings: [] }
const npmAccount = projectAccount({ cli: 'npm' })
const noImpact = (accountId: string | null = null) => http.get(apiUrl('/projects/:projectId/credential-account-impact'), () => HttpResponse.json({ projectId: defaultProject.id, credentialsRevision: 1, accountId, agents: [] }))

// A project Agent's CLI row on the config page opens to show where it takes its account from.
async function openCli(user: ReturnType<typeof userEvent.setup>, name: string) {
  const row = await screen.findByRole('listitem', { name })
  await user.click(within(row).getByRole('button', { expanded: false }))
  return row
}

describe('Project accounts, formal HTTP fixture', () => {
  it('a new CLI account sends only the formal credential object and stays out of query and mutation caches; success clears the input', async () => {
    const user = userEvent.setup(), requests: unknown[] = []
    let accounts: Schemas['ProjectCredentialAccount'][] = []
    server.use(http.get(apiUrl('/cli-templates'), () => HttpResponse.json({ templates: [npmTemplate] })),
      http.get(apiUrl('/projects/:projectId/credential-accounts'), () => HttpResponse.json({ projectId: defaultProject.id, credentialsRevision: 1, accounts })),
      noImpact(),
      http.post(apiUrl('/projects/:projectId/credential-accounts'), async ({ request }) => { requests.push(await request.json()); accounts = [npmAccount]; return HttpResponse.json(accounts[0], { status: 201 }) }),
    )
    const { client } = renderRoutes([{ path: '/', element: <DraftNavigationGuard><ProjectAccounts projectId={defaultProject.id} /></DraftNavigationGuard> }], '/')
    await user.selectOptions(await screen.findByLabelText('Add CLI account · tool'), await screen.findByRole('option', { name: 'npm' }))
    await user.click(screen.getByRole('button', { name: 'Enter account by template' }))
    await user.type(screen.getByLabelText('Account name'), 'Project account A'); await user.type(screen.getByLabelText(/^Token/), 'fixture-secret')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.queryByLabelText(/^Token/)).toBeNull())
    expect(requests).toEqual([{ purpose: 'cli', cli: 'npm', name: 'Project account A', credential: { type: 'cli', fields: { token: 'fixture-secret' } } }])
    expect(await screen.findByText('Saved', { exact: true })).toBeInTheDocument()
    expect(JSON.stringify(client.getQueryCache().getAll().map(item => item.state))).not.toContain('fixture-secret')
    expect(JSON.stringify(client.getMutationCache().getAll().map(item => item.state))).not.toContain('fixture-secret')
  })

  it('a remote delete of the account being edited does not unmount the secret draft; after 412 the tombstone read cannot be adopted or revived', async () => {
    const user = userEvent.setup(), account = npmAccount
    let accounts = [account], puts = 0
    server.use(http.get(apiUrl('/cli-templates'), () => HttpResponse.json({ templates: [npmTemplate] })),
      http.get(apiUrl('/projects/:projectId/credential-accounts'), () => HttpResponse.json({ projectId: defaultProject.id, credentialsRevision: 1, accounts })),
      noImpact(account.id),
      http.get(apiUrl('/projects/:projectId/credential-accounts/:accountId'), () => HttpResponse.json({ ...account, status: 'deleted', revision: 2, deletedAt: account.updatedAt })),
      http.put(apiUrl('/projects/:projectId/credential-accounts/:accountId/credential'), () => { puts++; return HttpResponse.json(errorBody('precondition_failed'), { status: 412 }) }),
    )
    const { client } = renderRoutes([{ path: '/', element: <DraftNavigationGuard><ProjectAccounts projectId={defaultProject.id} /></DraftNavigationGuard> }], '/')
    await user.click(await screen.findByRole('button', { name: 'Replace credential' }))
    await user.type(screen.getByLabelText(/^Token/), 'keep-local-secret')
    accounts = []
    await act(() => client.invalidateQueries({ queryKey: credentialKeys.project(defaultProject.id) }))
    expect(screen.getByLabelText(/^Token/)).toHaveValue('keep-local-secret')
    expect(await screen.findByText(/The account is no longer in the list; your edit is kept/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText(/The account was deleted, so it can't be replaced/)
    expect(screen.getByRole('button', { name: 'Reviewed, adopt this version' })).toBeDisabled()
    expect(puts).toBe(1)
  })

  it('a project Agent has no private secret entry: its CLI takes a project account', async () => {
    const agent = makeAgent({ clis: [{ name: 'gh', hasTemplate: true, credential: null }] })
    const env = await renderConfig({ agent })
    await openCli(env.user, 'gh')
    await screen.findByText('No matching account; set one up in project settings')
    expect(screen.queryByRole('button', { name: 'Enter credential' })).toBeNull()
  })

  it('a selection 412 submits only once and keeps the selection draft; after review it saves the single item with the latest configVersion', async () => {
    const agent = makeAgent({ clis: [{ name: 'gh', hasTemplate: true, credential: null }] }), a = projectAccount(), b = projectAccount({ id: '10000000-0000-7000-8000-000000000002', name: 'Account B', status: 'unavailable' }), bodies: unknown[] = []
    let data = emptySelections(agent)
    data.selections[0] = { ...data.selections[0], mode: 'automatic', selectedAccountId: null, status: 'selection_required', candidates: [a, b] }
    const env = await renderConfig({ agent, handlers: [
      http.get(apiUrl(`/agents/${agent.id}`), () => HttpResponse.json({ ...agent, configVersion: data.configVersion })),
      http.get(apiUrl(`/agents/${agent.id}/credential-selections`), () => HttpResponse.json(data)),
      http.put(apiUrl(`/agents/${agent.id}/credential-selections`), async ({ request }) => {
        bodies.push(await request.json())
        if (bodies.length === 1) {
          data = { ...data, configVersion: 2 }
          return HttpResponse.json(errorBody('precondition_failed', 'The configuration has changed'), { status: 412 })
        }
        data = { ...data, configVersion: 3, selections: [{ ...data.selections[0], mode: 'explicit', selectedAccountId: a.id, resolvedAccountId: a.id, status: 'resolved' }] }
        return HttpResponse.json(data)
      }),
    ] })
    const area = await openCli(env.user, 'gh')
    await within(area).findByText(/Several matching accounts/)
    await env.user.selectOptions(within(area).getByLabelText('gh project account'), a.id)
    await env.user.click(within(area).getByRole('button', { name: 'Save selection' }))
    await within(area).findByText('The config was updated elsewhere; your changes weren\'t saved')
    expect(bodies).toHaveLength(1); expect(within(area).getByLabelText('gh project account')).toHaveValue(a.id)
    await env.user.click(within(area).getByRole('button', { name: 'Reviewed, adopt this version' }))
    await env.user.click(within(area).getByRole('button', { name: 'Save selection' }))
    await within(area).findByText('Uses the chosen project account')
    expect(bodies).toEqual([1, 2].map(expectedConfigVersion => ({ purpose: 'cli', cli: 'gh', accountId: a.id, expectedConfigVersion })))
  })

  it('writes are blocked while the Agent config and the selection version differ; saving is allowed only after a refresh syncs them', async () => {
    const agent = makeAgent({ clis: [{ name: 'gh', hasTemplate: true, credential: null }] }), data = emptySelections(agent), writes: unknown[] = []
    data.configVersion = 2
    data.selections[0] = { ...data.selections[0], mode: 'automatic', selectedAccountId: null, status: 'selection_required', candidates: [projectAccount(), projectAccount({ id: '10000000-0000-7000-8000-000000000002' })] }
    let current = agent
    const env = await renderConfig({ agent, handlers: [
      http.get(apiUrl(`/agents/${agent.id}`), () => HttpResponse.json(current)),
      http.get(apiUrl(`/agents/${agent.id}/credential-selections`), () => HttpResponse.json(data)),
      http.put(apiUrl(`/agents/${agent.id}/credential-selections`), async ({ request }) => { writes.push(await request.json()); return HttpResponse.json(data) }),
    ] })
    const area = await openCli(env.user, 'gh')
    await within(area).findByText(/The CLI config and the account source are out of sync/)
    expect(within(area).getByLabelText('gh project account')).toBeDisabled()
    expect(within(area).getByRole('button', { name: 'Save selection' })).toBeDisabled()
    expect(writes).toHaveLength(0)
    current = { ...agent, configVersion: 2 }
    await act(() => env.client.invalidateQueries({ queryKey: ['agent', agent.id] }))
    await waitFor(() => expect(within(area).getByLabelText('gh project account')).toBeEnabled())
    await env.user.selectOptions(within(area).getByLabelText('gh project account'), projectAccount().id)
    await env.user.click(within(area).getByRole('button', { name: 'Save selection' }))
    await waitFor(() => expect(writes).toEqual([{ purpose: 'cli', cli: 'gh', accountId: projectAccount().id, expectedConfigVersion: 2 }]))
  })

  it('a replace draft and a new account draft share one leave guard; saving one does not clear the other', async () => {
    const user = userEvent.setup(), puts: unknown[] = []
    server.use(
      http.get(apiUrl('/cli-templates'), () => HttpResponse.json({ templates: [npmTemplate, larkTemplate] })),
      http.get(apiUrl('/projects/:projectId/credential-accounts'), () => HttpResponse.json({ projectId: defaultProject.id, credentialsRevision: 1, accounts: [npmAccount] })),
      noImpact(),
      http.put(apiUrl('/projects/:projectId/credential-accounts/:accountId/credential'), async ({ request }) => { puts.push(await request.json()); return HttpResponse.json({ ...npmAccount, revision: 2 }) }),
    )
    const env = renderRoutes([
      { path: '/', element: <DraftNavigationGuard><ProjectAccounts projectId={defaultProject.id} /></DraftNavigationGuard> },
      { path: '/other', element: <p>Left settings</p> },
    ], '/')
    await user.click(await screen.findByRole('button', { name: 'Replace credential' }))
    await user.type(screen.getByLabelText(/^Token/), 'replace-local-secret')
    expect(screen.getByText(/Tools without a template can't be entered/)).toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('Add CLI account · tool'), 'lark-cli')
    await user.click(screen.getByRole('button', { name: 'Enter an app identity account' }))
    expect(screen.getByLabelText('App Secret *')).toHaveAttribute('type', 'password')
    expect(screen.getByLabelText('Brand *')).toHaveValue('feishu')
    await user.type(screen.getByLabelText('App Secret *'), 'cli-local-secret')
    await act(async () => { void env.router.navigate('/other') })
    expect(await screen.findAllByRole('alertdialog')).toHaveLength(1)
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }))
    expect(screen.getByLabelText(/^Token/)).toHaveValue('replace-local-secret')
    expect(screen.getByLabelText('App Secret *')).toHaveValue('cli-local-secret')
    const replace = screen.getByLabelText(/^Token/).closest('form')!
    await user.click(within(replace).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.queryByLabelText(/^Token/)).toBeNull())
    expect(screen.getByLabelText('App Secret *')).toHaveValue('cli-local-secret')
    expect(puts).toEqual([{ credential: { type: 'cli', fields: { token: 'replace-local-secret' } }, expectedRevision: 1 }])
    await act(async () => { void env.router.navigate('/other') })
    expect(await screen.findAllByRole('alertdialog')).toHaveLength(1)
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Leave' }))
    expect(await screen.findByText('Left settings')).toBeInTheDocument()
    expect(screen.queryByLabelText('App Secret *')).toBeNull()
  })
})

// Credentials tab: the project's CLI accounts, with progressive disclosure.
describe('Embedded in project settings Credentials tab', () => {
  it('lists the CLI accounts with no category filter (the project keeps no model accounts)', async () => {
    const accounts = [projectAccount({ id: '10000000-0000-7000-8000-000000000012', name: 'GitHub bot', purpose: 'cli', cli: 'gh', authMethod: 'oauth' })]
    server.use(
      http.get(apiUrl('/cli-templates'), () => HttpResponse.json({ templates: [] })),
      http.get(apiUrl('/projects/:projectId/credential-accounts'), () => HttpResponse.json({ projectId: defaultProject.id, credentialsRevision: 1, accounts })),
    )
    renderRoutes([{ path: '/', element: <DraftNavigationGuard><ProjectCredentialSettings projectId={defaultProject.id} embedded /></DraftNavigationGuard> }], '/')
    const cli = await screen.findByRole('region', { name: 'CLI accounts' })
    expect(within(cli).getByRole('heading', { level: 3, name: 'CLI accounts' })).toBeInTheDocument()
    expect(cli).not.toHaveClass('shadow-print-rest', 'bg-paper-raised')
    expect(screen.queryByRole('radiogroup')).toBeNull()
    expect(screen.queryByRole('region', { name: 'Model accounts' })).toBeNull()
    expect(await within(cli).findByText('GitHub bot')).toBeInTheDocument()
    // Heavy sub-panels stay collapsed by default until toggled open.
    expect(within(cli).getByRole('button', { name: 'Verify' })).toHaveAttribute('aria-expanded', 'false')
    expect(within(cli).getByRole('button', { name: 'Re-login' })).toHaveAttribute('aria-expanded', 'false')
  })

  it('when unavailable, the notice goes straight into the section without its own heading', async () => {
    server.use(http.get(apiUrl('/projects/:projectId/credential-accounts'), () => HttpResponse.json(errorBody('not_found', 'not found'), { status: 404 })))
    renderRoutes([{ path: '/', element: <DraftNavigationGuard><ProjectCredentialSettings projectId={defaultProject.id} embedded /></DraftNavigationGuard> }], '/')
    await screen.findByRole('button', { name: 'Add account' })
    expect(screen.queryByRole('heading', { name: 'Project accounts' })).toBeNull()
    expect(screen.queryByRole('region')).toBeNull()
  })
})
