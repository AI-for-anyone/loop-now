import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { createBrowserRouter, RouterProvider } from 'react-router'
import { describe, expect, it } from 'vitest'
import { routes } from '@/app/routes'
import type { Schemas } from '@/api/client'
import { keys } from '@/api/queries'
import { agentsUrl, apiUrl, defaultAgentsPath, defaultProject, errorBody, makeAgent, toListItem } from '@/test/api'
import { leaveAgent, renderConfig } from '@/test/config'
import { createTestQueryClient } from '@/test/render'
import { chooseModel } from '@/test/model-picker'
import { openInPanel } from '@/test/shell'

// The chosen model's row in the runner picker.
const chosenModel = (scope: HTMLElement) => within(scope).getAllByRole('treeitem').find((row) => row.getAttribute('aria-selected') === 'true' && !row.hasAttribute('aria-expanded'))

const projectPath = `/p/${defaultProject.name}`
const region = (name: string) => screen.getByRole('region', { name })
const saveButton = () => within(region('Basics')).getByRole('button', { name: 'Save' })
const openRunner = async (user: Awaited<ReturnType<typeof renderConfig>>['user']) => {
  const trigger = within(region('Basics')).getByRole('button', { name: /^Runs on/ })
  if (trigger.getAttribute('aria-expanded') !== 'true') await user.click(trigger)
  return screen.findByRole('dialog', { name: 'Runs on' })
}

describe('Leave confirmation for unsaved changes', () => {
  // On browser back/forward (POP navigation), popstate fires asynchronously; the memory router
  // fires it synchronously and cannot reproduce this, so a browser router is used here.
  it('on browser back, clicking "Leave" really leaves and the confirmation does not appear again', async () => {
    const agent = makeAgent()
    // Borrow renderConfig to register the API handlers, then render again with a browser router.
    const { unmount, user } = await renderConfig({ agent })
    unmount()
    window.history.replaceState(null, '', projectPath)
    const router = createBrowserRouter(routes)
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    )
    try {
      await user.click(await screen.findByRole('link', { name: new RegExp(`^${agent.name}`) }))
      await openInPanel(user, 'Config')
      await user.type(await screen.findByLabelText('Agent prompt'), 'New prompt')
      window.history.back()
      const dialog = await screen.findByRole('alertdialog')
      expect(dialog).toHaveTextContent('You have unsaved changes')
      await waitFor(() => expect(window.location.pathname).toMatch(/\/chat$/))
      await user.click(within(dialog).getByRole('button', { name: 'Leave' }))
      await waitFor(() => expect(window.location.pathname).toBe(projectPath))
      await waitFor(() => expect(router.state.location.pathname).toBe(projectPath))
      // Wait until every async popstate has been handled, and confirm that navigation was not blocked again.
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(screen.queryByRole('alertdialog')).toBeNull()
      expect(window.location.pathname).toBe(projectPath)
    } finally {
      router.dispose()
    }
  })

  it('deleting the Agent with unsaved changes goes straight back to the list', async () => {
    let deleted = false
    const agent = makeAgent()
    const { user, router } = await renderConfig({
      agent,
      handlers: [
        // After the deletion the list no longer contains it: the project has no Agents left, so
        // the Agent page stays on the first-use empty state instead of jumping to another Agent.
        http.get(agentsUrl, () => HttpResponse.json({ agents: deleted ? [] : [toListItem(agent)] })),
        http.delete(apiUrl(`/agents/${agent.id}`), () => {
          deleted = true
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    await user.type(screen.getByLabelText('Agent prompt'), 'Unsaved prompt')
    const danger = region('Delete Agent')
    await waitFor(() => expect(within(danger).getByRole('button', { name: 'Delete this Agent' })).toBeEnabled())
    await user.click(within(danger).getByRole('button', { name: 'Delete this Agent' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(deleted).toBe(true))
    await waitFor(() => expect(router.state.location.pathname).toBe(defaultAgentsPath))
    expect(screen.queryByText('You have unsaved changes. Leave anyway? They will be lost.')).toBeNull()
  })
})

describe('Following server refreshes', () => {
  it('without local changes, the form takes the latest server values and does not show unsaved', async () => {
    const agent = makeAgent()
    let current = agent
    const { client, user, router } = await renderConfig({ agent, handlers: [http.get(apiUrl(`/agents/${agent.id}`), () => HttpResponse.json(current))] })
    current = { ...agent, name: 'Renamed assistant', prompt: 'Prompt changed elsewhere', promptVersion: 2, model: { provider: 'openai', modelId: 'gpt-x' } }
    await client.invalidateQueries({ queryKey: keys.agent(agent.id) })
    await waitFor(() => expect(screen.getByLabelText('Display name')).toHaveValue('Renamed assistant'))
    expect(screen.getByLabelText('Agent prompt')).toHaveValue('Prompt changed elsewhere')
    const picker = await openRunner(user)
    await waitFor(() => expect(chosenModel(picker)).toHaveAccessibleName('GPT X (gpt-x)'))
    await user.click(within(picker).getByRole('button', { name: 'Done' }))
    expect(saveButton()).toBeDisabled()
    await leaveAgent(user)
    await waitFor(() => expect(router.state.location.pathname).toBe(projectPath))
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it("with local changes, keeps the person's edits and shows a notice; saving submits only the changed fields", async () => {
    let saved: unknown = null
    const agent = makeAgent()
    let current = agent
    const { client, user } = await renderConfig({
      agent,
      handlers: [
        http.get(apiUrl(`/agents/${agent.id}`), () => HttpResponse.json(current)),
        http.patch(apiUrl(`/agents/${agent.id}`), async ({ request }) => {
          saved = await request.json()
          current = { ...current, ...(saved as Schemas['AgentUpdate']) }
          return HttpResponse.json(current)
        }),
      ],
    })
    await user.clear(screen.getByLabelText('Display name'))
    await user.type(screen.getByLabelText('Display name'), 'My name')
    current = { ...agent, name: 'Renamed assistant', prompt: 'Prompt changed elsewhere' }
    await client.invalidateQueries({ queryKey: keys.agent(agent.id) })
    // The server's new prompt reaches the input only after the prompt editor syncs it, so wait
    // for it to arrive; the name the person edited never changes, so it can't be used to wait on.
    await waitFor(() => expect(screen.getByLabelText('Agent prompt')).toHaveValue(current.prompt))
    expect(screen.getByLabelText('Display name')).toHaveValue('My name')
    expect(within(region('Basics')).getByText(/The server's config was updated/)).toBeInTheDocument()
    await user.click(saveButton())
    await waitFor(() => expect(saved).toEqual({ name: 'My name' }))
    await waitFor(() => expect(within(region('Basics')).queryByText(/The server's config was updated/)).toBeNull())
    await waitFor(() => expect(saveButton()).toBeDisabled())
  })

  it("with local changes, the notice also shows when only untouched fields changed elsewhere; after saving one's own changes it no longer shows", async () => {
    const agent = makeAgent()
    let current = agent
    const { client, user } = await renderConfig({
      agent,
      handlers: [
        http.get(apiUrl(`/agents/${agent.id}`), () => HttpResponse.json(current)),
        http.patch(apiUrl(`/agents/${agent.id}`), async ({ request }) => {
          current = { ...current, ...((await request.json()) as Schemas['AgentUpdate']) }
          return HttpResponse.json(current)
        }),
      ],
    })
    await user.clear(screen.getByLabelText('Display name'))
    await user.type(screen.getByLabelText('Display name'), 'My name')
    current = { ...agent, model: { provider: 'openai', modelId: 'gpt-x' } }
    await client.invalidateQueries({ queryKey: keys.agent(agent.id) })
    // Same as above: wait for the notice that the server config was updated, not for the name, which never changes.
    await waitFor(() => expect(within(region('Basics')).getByText(/The server's config was updated/)).toBeInTheDocument())
    expect(screen.getByLabelText('Display name')).toHaveValue('My name')
    expect(screen.getByLabelText('Agent prompt')).toHaveValue(current.prompt)
    await user.click(saveButton())
    await waitFor(() => expect(saveButton()).toBeDisabled())
    await user.type(screen.getByLabelText('Display name'), ' again')
    expect(within(region('Basics')).queryByText(/The server's config was updated/)).toBeNull()
  })
})

describe('Model choice', () => {
  it('a model missing from the catalog is named as such, and other changes can be saved without touching it', async () => {
    let saved: unknown = null
    const agent = makeAgent({ model: { provider: 'anthropic', modelId: 'retired-model' } })
    const { user } = await renderConfig({
      agent,
      handlers: [
        http.patch(apiUrl(`/agents/${agent.id}`), async ({ request }) => {
          saved = await request.json()
          return HttpResponse.json(agent)
        }),
      ],
    })
    const basic = region('Basics')
    expect(await within(basic).findByText("anthropic / retired-model, used now, isn't in the model catalog")).toBeInTheDocument()
    await user.type(screen.getByLabelText('Display name'), '2')
    expect(saveButton()).toBeEnabled()
    await user.click(saveButton())
    await waitFor(() => expect(saved).toEqual({ name: 'dev-helper2' }))
  })

  it("when a provider's model list fails to load, shows the reason and keeps showing the current model", async () => {
    await renderConfig({
      handlers: [http.get(apiUrl('/model-providers/anthropic/models'), () => HttpResponse.json(errorBody('internal_error', 'boom'), { status: 500 }))],
    })
    const basic = region('Basics')
    expect(await within(basic).findByText('Couldn\'t load the model catalog, so the model can\'t be changed right now.')).toBeInTheDocument()
    expect(within(basic).getByText(/^Reason: Internal server error/)).toBeInTheDocument()
    expect(within(basic).getByRole('note')).toHaveTextContent('In use: anthropic / claude-sonnet-5-5')
  })

  it('when the provider list fails to load, the reason is shown as well', async () => {
    await renderConfig({
      handlers: [http.get(apiUrl('/model-providers'), () => HttpResponse.error())],
    })
    const basic = region('Basics')
    expect(await within(basic).findByText("Reason: Can't reach the server")).toBeInTheDocument()
    expect(within(basic).getByRole('note')).toHaveTextContent('In use: anthropic / claude-sonnet-5-5')
  })

  it('server field validation errors for the model show next to the model picker; all other field errors are listed', async () => {
    const agent = makeAgent()
    const { user } = await renderConfig({
      agent,
      handlers: [
        http.patch(apiUrl(`/agents/${agent.id}`), () =>
          HttpResponse.json(
            errorBody('validation_failed', 'model.modelId: Provider anthropic has no model claude-haiku-5-5', {
              fields: [
                { field: 'model.modelId', message: 'Provider anthropic has no model claude-haiku-5-5' },
                { field: 'prompt', message: 'Prompt is too long' },
                { field: 'other', message: 'Unknown field' },
              ],
            }),
            { status: 422 },
          ),
        ),
      ],
    })
    const basic = region('Basics')
    const picker = await openRunner(user)
    await chooseModel(user, picker, 'claude-haiku-5-5', { provider: 'anthropic' })
    await user.click(within(picker).getByRole('button', { name: 'Done' }))
    await user.click(saveButton())
    expect(await within(basic).findByText('Provider anthropic has no model claude-haiku-5-5')).toBeInTheDocument()
    const alert = within(basic).getByRole('alert')
    expect(alert).toHaveTextContent('prompt: Prompt is too long')
    expect(alert).toHaveTextContent('other: Unknown field')
    expect(alert).not.toHaveTextContent('model.modelId')
  })

  it('a retired provider no longer in the catalog is named as such and the user can switch to a listed model', async () => {
    let saved: unknown = null
    const agent = makeAgent({ model: { provider: 'retired-plugin-provider', modelId: 'old-model' } })
    const { user } = await renderConfig({
      agent,
      handlers: [
        http.patch(apiUrl(`/agents/${agent.id}`), async ({ request }) => {
          saved = await request.json()
          return HttpResponse.json({ ...agent, ...(saved as Schemas['AgentUpdate']) })
        }),
      ],
    })
    const basic = region('Basics')
    expect(await within(basic).findByText("retired-plugin-provider / old-model, used now, isn't in the model catalog")).toHaveAttribute('role', 'note')
    const picker = await openRunner(user)
    await chooseModel(user, picker, 'claude-haiku-5-5', { provider: 'anthropic' })
    await user.click(within(picker).getByRole('button', { name: 'Done' }))
    await user.click(saveButton())
    await waitFor(() => expect(saved).toEqual({ model: { provider: 'anthropic', modelId: 'claude-haiku-5-5' } }))
  })
})
