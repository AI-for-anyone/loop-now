import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { routes } from '@/app/routes'
import { apiUrl } from '@/test/api'
import { renderRoutes } from '@/test/render'
import { server } from '@/test/server'
import { baseHandlers } from '@/test/shell'

describe('Switching computers in the Chinese UI', () => {
  it('shows Chinese labels for this computer, online links, and offline computers', async () => {
    server.use(
      http.get(apiUrl('/usage'), () => HttpResponse.json({ from: null, to: null, rows: [] })),
      http.get(apiUrl('/anomalies'), () => HttpResponse.json({ items: [], total: 0, nextCursor: null })),
      http.get(apiUrl('/relay/hosts'), () =>
        HttpResponse.json({
          hosts: [
            {
              id: 'host_self',
              name: '工作室 Mac',
              hostname: 'studio.loop-now.app',
              url: 'https://studio.loop-now.app',
              online: true,
              lastSeenAt: '2026-11-28T12:00:00Z',
              self: true,
              openUrl: 'https://loop-now.app/open/host_self',
            },
            {
              id: 'host_other',
              name: '出差笔记本',
              hostname: 'travel.loop-now.app',
              url: 'https://travel.loop-now.app',
              online: true,
              lastSeenAt: '2026-11-28T12:01:00Z',
              self: false,
              openUrl: 'https://loop-now.app/open/host_other',
            },
            {
              id: 'host_off',
              name: '家里 Mini',
              hostname: 'home.loop-now.app',
              url: 'https://home.loop-now.app',
              online: false,
              lastSeenAt: '2026-11-28T09:00:00Z',
              self: false,
              openUrl: 'https://loop-now.app/open/host_off',
            },
          ],
        }),
      ),
      ...baseHandlers([]),
    )

    const user = userEvent.setup()
    renderRoutes(routes, '/')

    await screen.findByRole('heading', { level: 1 })
    await user.click(screen.getByRole('button', { name: /^账号与设置：/ }))

    const computers = await screen.findByRole('group', { name: '你的电脑' })
    expect(within(computers).getByText('当前电脑')).toBeInTheDocument()
    const online = within(computers).getByRole('menuitem', { name: /出差笔记本/ })
    expect(online).toHaveAttribute('href', 'https://loop-now.app/open/host_other')
    expect(online).toHaveAttribute('target', '_blank')
    expect(online).toHaveTextContent('在线')
    const offline = within(computers).getByRole('menuitem', { name: /家里 Mini/ })
    expect(offline).not.toHaveAttribute('href')
    expect(offline).toHaveTextContent(/离线$/)
    expect(offline).toHaveAttribute('title', expect.stringMatching(/^家里 Mini · 上次在线 /))
  })
})
