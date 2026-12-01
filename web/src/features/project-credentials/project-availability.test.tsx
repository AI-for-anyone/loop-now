import userEvent from '@testing-library/user-event'
import { act, screen, waitFor } from '@testing-library/react'
import { focusManager } from '@tanstack/react-query'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { apiUrl, defaultProject, errorBody, unknownEndpointBody } from '@/test/api'
import { renderRoutes } from '@/test/render'
import { server } from '@/test/server'
import type { Schemas } from '@/api/client'
import { credentialKeys } from '@/api/project-credentials'
import { DraftNavigationGuard } from '@/features/prompts/DraftNavigationGuard'
import { ProjectCredentialSettings } from './ProjectAccounts'

// A CLI template with one secret field and no login flow of its own.
const npmTemplate: Schemas['CliTemplate'] = { name: 'npm', version: '10.9.0', fields: [{ name: 'token', label: 'Token', type: 'secret', required: true }], injection: 'env', install: { status: 'installed' }, warnings: [] }

function renderSettings() {
  return renderRoutes([{ path: '/', element: <DraftNavigationGuard><ProjectCredentialSettings projectId={defaultProject.id} /></DraftNavigationGuard> }], '/')
}

describe('Project credentials with an old backend', () => {
  it('an exact missing route shows one combined notice and queries no impact or operation; reading again on focus recovers automatically with a new backend', async () => {
    let supported = false, lists = 0, ancillary = 0, writes = 0
    server.use(
      http.get(apiUrl('/projects/:projectId/credential-accounts'), () => {
        lists++
        return supported ? HttpResponse.json({ projectId: defaultProject.id, credentialsRevision: 0, accounts: [] }) : HttpResponse.json(unknownEndpointBody(), { status: 404 })
      }),
      http.get(apiUrl('/cli-templates'), () => HttpResponse.json({ templates: [] })),
      http.get(apiUrl('/projects/:projectId/credential-account-impact'), () => { ancillary++; return HttpResponse.json({}) }),
      http.post(apiUrl('/projects/:projectId/credential-accounts'), () => { writes++; return HttpResponse.json({}) }),
    )
    renderSettings()
    await screen.findByText(/This server doesn't support project credentials yet/)
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Browser login' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Add account' })).toBeDisabled()
    expect(screen.queryByText('No accounts yet')).toBeNull()
    expect(screen.queryByLabelText('Add CLI account · tool')).toBeNull()
    expect(ancillary).toBe(0); expect(writes).toBe(0)
    supported = true
    await act(async () => { focusManager.setFocused(false); focusManager.setFocused(true) })
    await screen.findByLabelText('Add CLI account · tool')
    expect(screen.queryByText(/This server doesn't support project credentials yet/)).toBeNull()
    expect(screen.getByLabelText('Add CLI account · tool')).toBeEnabled()
    expect(screen.getAllByText('No accounts yet')).toHaveLength(1)
    expect(lists).toBeGreaterThanOrEqual(2)
    expect(ancillary).toBe(0); expect(writes).toBe(0)
    focusManager.setFocused(undefined)
  })

  it('a real resource 404 is still a resource error, not inferred as unsupported or as no accounts; an existing draft is hidden for a while and then restored', async () => {
    const user = userEvent.setup()
    let gone = false
    server.use(
      http.get(apiUrl('/projects/:projectId/credential-accounts'), () => gone ? HttpResponse.json(errorBody('not_found', 'Project not found'), { status: 404 }) : HttpResponse.json({ projectId: defaultProject.id, credentialsRevision: 0, accounts: [] })),
      http.get(apiUrl('/cli-templates'), () => HttpResponse.json({ templates: [npmTemplate] })),
    )
    server.use(http.get(apiUrl('/projects/:projectId/credential-account-impact'), () => HttpResponse.json({ projectId: defaultProject.id, credentialsRevision: 0, accountId: null, agents: [] })))
    const { client } = renderSettings()
    await user.selectOptions(await screen.findByLabelText('Add CLI account · tool'), await screen.findByRole('option', { name: 'npm' }))
    await user.click(screen.getByRole('button', { name: 'Enter account by template' }))
    await user.type(screen.getByLabelText(/^Token/), 'local-fixture-draft')
    gone = true
    await act(() => client.invalidateQueries({ queryKey: credentialKeys.project(defaultProject.id) }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Not found, or already deleted'))
    expect(screen.queryByText(/This server doesn't support project credentials yet/)).toBeNull()
    expect(screen.queryByRole('combobox')).toBeNull()
    expect(screen.getByRole('button', { name: 'Browser login' })).toBeDisabled()
    gone = false
    await act(() => client.invalidateQueries({ queryKey: credentialKeys.project(defaultProject.id) }))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(screen.getByLabelText(/^Token/)).toBeVisible()
    expect(screen.getByLabelText(/^Token/)).toHaveValue('local-fixture-draft')
  })
})
