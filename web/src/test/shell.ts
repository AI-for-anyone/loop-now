import { screen, waitFor, within } from '@testing-library/react'
import type { UserEvent } from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { onTestFinished } from 'vitest'
import type { Schemas } from '@/api/client'
import { t } from '@/i18n'
import { agentsUrl, apiUrl, context, defaultProject, makeAgent, makeMessagePage, makeStatus, toListItem } from './api'
import { emptySelections } from './project-credentials'

// Default endpoint handlers for the whole console. MSW matches in order within one server.use, so overrides in tests must come before them.
export function baseHandlers(agents: Schemas['Agent'][] = [makeAgent()]) {
  return [
    http.get(apiUrl('/context'), () => HttpResponse.json(context)),
    http.get(apiUrl('/health'), () => HttpResponse.json({ ok: true, database: { ok: true } })),
    http.get(agentsUrl, () => HttpResponse.json({ agents: agents.map((a) => toListItem(a)) })),
    ...agents.map((a) => http.get(apiUrl(`/agents/${a.id}`), () => HttpResponse.json(a))),
    ...agents.map((a) => http.get(apiUrl(`/agents/${a.id}/status`), () => HttpResponse.json(makeStatus(a.id)))),
    ...agents.map((a) => http.get(apiUrl(`/agents/${a.id}/credential-selections`), () => HttpResponse.json(emptySelections(a)))),
    ...agents.map((a) => http.get(apiUrl(`/agents/${a.id}/skills`), () => HttpResponse.json({ skills: [] }))),
    ...agents.map((a) => http.get(apiUrl(`/agents/${a.id}/messages`), () => HttpResponse.json(makeMessagePage([])))),
    http.get(apiUrl('/model-providers'), () => HttpResponse.json({ providers: [] })),
    http.get(apiUrl('/model-providers/:providerId/models'), ({ params }) => HttpResponse.json({ providerId: String(params.providerId), models: [] })),
    http.get(apiUrl('/cli-templates'), () => HttpResponse.json({ templates: [] })),
    http.get(apiUrl('/skills'), () => HttpResponse.json({ skills: [] })),
  ]
}

// The left sidebar and its links; the one with aria-current page is the current item. Link
// text includes the status labels and the screen-reader text "Needs your reply".
export const sidebar = () => screen.getByRole('navigation', { name: t.shell.nav })
export const sidebarLinks = () => within(sidebar()).getAllByRole('link')
export const currentSidebarLinks = () => sidebarLinks().filter((link) => link.getAttribute('aria-current') === 'page')
export const findProjectAgentsList = (projectName = defaultProject.name) =>
  within(sidebar()).findByRole('list', { name: t.shell.tree.projectAgents(projectName) })
export const getProjectAgentsList = (projectName = defaultProject.name) =>
  within(sidebar()).getByRole('list', { name: t.shell.tree.projectAgents(projectName) })
export const userMenuButton = (nav: HTMLElement = sidebar()) =>
  within(nav).getByRole('button', { name: /^Account and settings:/ })

// The console as on an upright phone (every "(width < …)" query matches) until the test ends.
export function actAsPhone() {
  const original = window.matchMedia
  window.matchMedia = ((query: string) => ({
    matches: query.startsWith('(width <'),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia
  onTestFinished(() => {
    window.matchMedia = original
  })
}

// Opens the phone's drawer and gives its navigation. A page puts its own top bar up once it has loaded, so the button is pressed again when
// it was replaced meanwhile.
export async function openPhoneDrawer(user: UserEvent) {
  return waitFor(
    async () => {
      const open = screen.queryByRole('navigation', { name: t.shell.nav })
      if (open) return open
      await user.click(screen.getByRole('button', { name: /^Open navigation/ }))
      return screen.getByRole('navigation', { name: t.shell.nav })
    },
    { timeout: 3000 },
  )
}
