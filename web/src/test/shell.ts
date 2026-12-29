import { act, screen, waitFor, within } from '@testing-library/react'
import type { UserEvent } from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { expect, onTestFinished } from 'vitest'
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

// The panel at the right of an Agent's conversation, one of its tabs, and one of the Agent's pages opened there as a person does it: in
// the menu beside the Agent's name.
export const panel = () => screen.getByRole('region', { name: t.filePanel.label })
export const findPanelTab = async (name: string) => within(await screen.findByRole('region', { name: t.filePanel.label })).findByRole('tab', { name })
export async function openInPanel(user: UserEvent, page: string) {
  await user.click(await screen.findByRole('button', { name: t.agents.menu.label }))
  await user.click(await within(await screen.findByRole('dialog', { name: t.agents.menu.title })).findByRole('button', { name: page }))
  await waitFor(async () => expect(await findPanelTab(page)).toHaveAttribute('aria-selected', 'true'))
}

// How wide the window is until the test ends (1024 px by default). Set it before the console is rendered.
export function setWindowWidth(width: number) {
  const original = window.innerWidth
  window.innerWidth = width
  onTestFinished(() => {
    window.innerWidth = original
  })
}

// A window whose width can change during a test: media queries on the width follow it. Call it before the console is rendered; it returns
// what makes the window another width.
export function resizableWindow(width: number) {
  const original = window.matchMedia
  setWindowWidth(width)
  const queries = new Set<{ query: string; onChange: (event: { matches: boolean }) => void }>()
  const rem = (query: string, pattern: RegExp) => Number(pattern.exec(query)?.[1] ?? NaN) * 16
  const matches = (query: string) => query.split(',').some((part) => window.innerWidth < rem(part, /^\s*\(width < ([\d.]+)rem\)/) || window.innerWidth >= rem(part, /^\s*\(min-width: ([\d.]+)rem\)/))
  window.matchMedia = ((query: string) => ({
    get matches() {
      return matches(query)
    },
    media: query,
    addEventListener: (_: string, onChange: (event: { matches: boolean }) => void) => queries.add({ query, onChange }),
    removeEventListener: (_: string, onChange: (event: { matches: boolean }) => void) => {
      for (const entry of queries) if (entry.onChange === onChange) queries.delete(entry)
    },
  })) as unknown as typeof window.matchMedia
  onTestFinished(() => {
    window.matchMedia = original
  })
  return (next: number) =>
    act(() => {
      window.innerWidth = next
      for (const { query, onChange } of [...queries]) onChange({ matches: matches(query) })
      window.dispatchEvent(new Event('resize'))
    })
}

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

// A computer: its main pointer is a mouse or a trackpad, which can drag. Until the test ends; no other media query matches.
export function actAsComputer() {
  const original = window.matchMedia
  window.matchMedia = ((query: string) => ({ matches: query === '(pointer: fine)', media: query, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia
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
