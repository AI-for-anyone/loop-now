import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { tasksPath } from '@/api/tasks'
import { routes } from '@/app/routes'
import { locale } from '@/i18n/locale'
import { agentsUrl, apiUrl, context, defaultAgentPath, defaultProject, makeActivity, makeAgent, makeProject, makeTaskStep, projectsUrl, toListItem } from '@/test/api'
import { makeSleep } from '@/test/sleep'
import { FakeEventSource } from '@/test/fake-event-source'
import { projectBackend } from '@/test/projects'
import { emptyStatsFixture } from '@/test/stats-fixture'
import { makeTaskDetail, taskListHandler } from '@/test/tasks'
import { renderChat } from '@/test/chat'
import { renderConfig } from '@/test/config'
import { makeAgentOverview, renderOverview } from '@/test/overview'
import { fakePlugins } from '@/test/plugins'
import { renderRoutes } from '@/test/render'
import { server } from '@/test/server'
import { baseHandlers, currentSidebarLinks, sidebar, sidebarLinks } from '@/test/shell'

// Chinese console: one smoke test per main page, confirming that each area renders the Chinese copy table. The behaviour of
// every page is covered by the English suite next to its code; this only checks that the Chinese UI is wired up.
// (These replace app/english.test.tsx, which did the same for English while the main suite ran in Chinese.)
describe('Chinese console', () => {
  it('picks zh-CN from the browser language', () => {
    expect(locale).toBe('zh-CN')
  })

  it('sidebar tree and bottom account menu', async () => {
    const agent = makeAgent({ name: 'dev-helper' })
    server.use(...baseHandlers([agent]))
    const user = userEvent.setup()
    renderRoutes(routes, defaultAgentPath(agent.id, 'config'))
    const list = await within(sidebar()).findByRole('list', { name: 'test-project 的 Agent' })
    const agentLink = await within(list).findByRole('link', { name: /^dev-helper · 还没聊过/ })
    await waitFor(() => expect(agentLink).toHaveAttribute('title', 'dev-helper\n还没聊过\nPi'))
    expect(sidebarLinks().map((link) => link.textContent)).toEqual(['LOOP NOW', 'test-project', 'dev-helper'])
    const accountBtn = within(sidebar()).getByRole('button', { name: /^账号与设置：/ })
    expect(accountBtn).toBeInTheDocument()
    expect(screen.getByRole('separator', { name: '调整侧边栏宽度' })).toBeInTheDocument()
    await user.click(accountBtn)
    const menu = await screen.findByRole('menu')
    for (const label of ['概览', '任务', '设置', '远程访问', '外观', '插件市场', 'Skills 库', '统计', '外部身份']) {
      expect(within(menu).getByRole('menuitem', { name: new RegExp(label) })).toBeInTheDocument()
    }
  })

  it('sidebar Agent status symbols use Chinese tooltips and screen-reader text', async () => {
    const busy = makeAgent({ name: 'a-busy', busy: true })
    const bg = makeAgent({ name: 'b-bg', backgroundTaskCount: 2 })
    const sleeping = makeAgent({ name: 'c-sleep' })
    const manager = makeAgent({ name: 'd-mgr', isManager: true })
    const taskSteps = [makeTaskStep({ number: 703, stepTitle: '合并和调整' }), makeTaskStep({ taskId: 'task-8', number: 715, stepTitle: '检查', waiting: true })]
    const sleep = makeSleep({ agentId: sleeping.id, reason: '等待确认', wakeAt: new Date(Date.now() + 120_000).toISOString() })
    server.use(
      http.get(agentsUrl, () =>
        HttpResponse.json({
          agents: [{ ...toListItem(busy), activity: makeActivity({ state: 'busy', kind: 'command', text: 'npm test' }) }, toListItem(bg), { ...toListItem(sleeping), sleep, sleepRevision: sleep.revision }, { ...toListItem(manager), taskSteps }],
        }),
      ),
      ...baseHandlers([busy, bg, sleeping, manager]),
    )
    renderRoutes(routes, defaultAgentPath(busy.id, 'config'))
    const list = await within(sidebar()).findByRole('list', { name: 'test-project 的 Agent' })
    expect(await within(list).findByRole('link', { name: /^a-busy · / })).toHaveAccessibleName(/^a-busy · 在忙 · 在跑 npm test/)
    const row = (name: string) => within(list).getByRole('link', { name: new RegExp(`^${name}`) })
    expect(row('b-bg')).toHaveAttribute('title', expect.stringMatching(/^b-bg\n空闲，2 个后台任务还在运行\n/))
    expect(row('b-bg').querySelector('[data-status="background"]')).not.toBeNull()
    expect(row('c-sleep')).toHaveAccessibleName(/睡/)
    expect(row('c-sleep').querySelector('[data-status="sleep"]')).not.toBeNull()
    expect(row('d-mgr')).toHaveAccessibleName(/^d-mgr · Manager · /)
    expect(row('d-mgr').querySelector('[data-manager]')).not.toBeNull()
    expect(row('d-mgr')).toHaveAttribute('title', 'd-mgr\nManager\n还没聊过\n在做 #703：合并和调整\n停在 #715：检查，等你\nPi')
  })

  it('overview sections and run status summary', async () => {
    const { snapshot, user } = await renderOverview()
    await snapshot([makeAgentOverview({ name: 'dev-helper' })])
    const tiles = screen.getByRole('list', { name: '运行状态汇总' })
    for (const label of ['回复中', '空闲', '排队中']) expect(within(tiles).getByText(label)).toBeInTheDocument()
    const tabs = screen.getByRole('tablist', { name: '概览分区' })
    expect(screen.getByRole('region', { name: '运行状态' })).toBeInTheDocument()
    await user.click(within(tabs).getByRole('tab', { name: /^24h 异常/ }))
    expect(screen.getByRole('region', { name: '异常与失败' })).toBeInTheDocument()
    await user.click(within(tabs).getByRole('tab', { name: '用量' }))
    expect(screen.getByRole('region', { name: '用量' })).toBeInTheDocument()
  })

  it('chat composer', async () => {
    await renderChat()
    const box = screen.getByRole('textbox', { name: '消息' })
    expect(box).toHaveAttribute('placeholder', '给 dev-helper 发消息')
    // The Chinese UI writes Enter as “回车” in the send button tooltip.
    expect(screen.getByRole('button', { name: '发送' })).toHaveAttribute('title', '发送 (回车)')
  })

  it('Agent header bar, More menu and the panel at the right', async () => {
    const agent = makeAgent({ name: 'dev-helper', address: 'test-org/test-project/dev-helper' })
    server.use(...baseHandlers([agent]))
    const user = userEvent.setup()
    renderRoutes(routes, defaultAgentPath(agent.id, 'config'))
    const side = await screen.findByRole('region', { name: '右侧面板' })
    expect(within(side).getByRole('tab', { name: '配置' })).toHaveAttribute('aria-selected', 'true')
    await user.click(within(side).getByRole('button', { name: '新标签页' }))
    for (const name of ['文件夹看和改它的文件', '配置Prompt、模型和工具', '收件箱发给它的消息']) expect(within(side).getByRole('button', { name })).toBeInTheDocument()
    await user.click(within(side).getByRole('button', { name: '收起右侧' }))
    expect(screen.getByRole('button', { name: '打开右侧' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '更多' }))
    const menu = await screen.findByRole('dialog', { name: 'Agent 信息' })
    expect(within(menu).getByText('Pi（本机）')).toBeInTheDocument()
    expect(within(menu).getByRole('button', { name: '复制地址' })).toBeInTheDocument()
    expect(within(menu).getByRole('link', { name: '返回项目 test-project' })).toBeInTheDocument()
  })

  it('Agent config sections', async () => {
    await renderConfig()
    for (const name of ['基本信息', 'Skills', '可用 CLI', '删除 Agent']) {
      expect(screen.getByRole('region', { name })).toBeInTheDocument()
    }
  })

  it('plugin market', async () => {
    server.use(...fakePlugins({ details: [] }).handlers, ...baseHandlers([]))
    renderRoutes(routes, '/plugins')
    expect(await screen.findByRole('heading', { name: '插件市场', level: 1 })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '安装插件' })).toBeInTheDocument()
  })

  it('global settings shows 中文 as the chosen language', async () => {
    server.use(...baseHandlers([]))
    renderRoutes(routes, '/settings')
    const group = await screen.findByRole('radiogroup', { name: '界面语言' })
    expect(within(group).getByRole('radio', { name: '中文' })).toHaveAttribute('aria-checked', 'true')
    expect(group).toHaveAccessibleDescription('只影响这个浏览器；切换后页面会重新加载。')
  })
  it('tasks', async () => {
    const detail = makeTaskDetail(defaultProject.id, defaultProject.name)
    detail.task = { ...detail.task, currentStepId: 'verify', currentStepTitle: '验证', reason: "The node's turn ended without submitting a result or leaving an open question.", reasonCode: 'turn_ended_without_result' }
    server.use(
      ...baseHandlers([]),
      http.get(projectsUrl, () => HttpResponse.json({ projects: [defaultProject] })),
      http.get(apiUrl(`/projects/${defaultProject.id}/tasks`), () => HttpResponse.json({ tasks: [detail.task], nextCursor: null })),
      taskListHandler([detail.task]),
    )
    renderRoutes(routes, tasksPath(defaultProject.name))
    act(() => FakeEventSource.instances.forEach((es) => es.open()))
    expect(await screen.findByRole('heading', { name: '任务', level: 1 })).toBeInTheDocument()
    await screen.findByRole('link', { name: detail.task.title })
    const list = screen.getByRole('list', { name: '任务' })
    expect(within(list).getByText('阻塞')).toBeVisible()
    expect(within(list).getByText('验证')).toHaveAttribute('title', 'verify')
    // A reason the platform wrote reads as the Chinese short sentence; the status tabs include “已取消” (Cancelled).
    expect(within(list).getByText('这一步结束时没交结果，也没留下问题')).toBeVisible()
    expect(within(screen.getByRole('group', { name: '状态筛选' })).getAllByRole('button').map((button) => button.textContent)).toEqual(['全部1', '进行中0', '阻塞1', '已完成0', '已取消0'])
    expect(screen.getByRole('navigation', { name: '翻页' })).toHaveTextContent('共 1 个')
    expect(currentSidebarLinks().map((link) => link.textContent)).toEqual(['test-project'])
  })

  it('project home and all-projects tasks', async () => {
    const agent = makeAgent({ name: 'dev-helper' })
    server.use(...baseHandlers([agent]))
    const view = renderRoutes(routes, `/p/${encodeURIComponent(defaultProject.name)}`)
    const tabs = await screen.findByRole('navigation', { name: 'test-project 分区' })
    expect(within(tabs).getAllByRole('link').map((link) => link.textContent)).toEqual(['概览', '任务', '文件夹', '设置'])
    expect(await screen.findByText('等你处理')).toBeInTheDocument()
    view.unmount()

    renderRoutes(routes, '/tasks')
    expect(await screen.findByRole('heading', { name: '任务', level: 1 })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: '项目' })).toHaveDisplayValue('全部项目')
  })

  it('project folder', async () => {
    server.use(
      http.get(apiUrl(`/projects/${defaultProject.id}/context-folder/entries`), () => HttpResponse.json({ path: '', entries: [], nextCursor: null })),
      ...baseHandlers([]),
    )
    renderRoutes(routes, `/p/${encodeURIComponent(defaultProject.name)}/folder`)
    expect(await screen.findByRole('heading', { name: '项目文件夹', level: 1 })).toBeInTheDocument()
    expect(await screen.findByRole('tree', { name: '文件树' })).toHaveTextContent('项目文件夹')
    expect(await screen.findByText('0 个文件夹 · 0 个文件')).toBeInTheDocument()
    expect(document.querySelector('[data-folder-footer]')).toHaveTextContent('0 个文件夹 · 0 个文件')
  })

  it('project settings', async () => {
    const other = makeProject({ name: 'model-access' })
    server.use(...projectBackend({ projects: [defaultProject, other], agents: [] }).handlers)
    renderRoutes(routes, `/p/${encodeURIComponent(other.name)}/settings`)
    expect(await screen.findByRole('heading', { name: '项目设置', level: 1 })).toBeInTheDocument()
    const nameCard = await screen.findByRole('region', { name: '项目名称' })
    expect(within(nameCard).getByRole('button', { name: '保存' })).toBeInTheDocument()
  })

  it('skills library', async () => {
    server.use(
      http.get(apiUrl('/context'), () => HttpResponse.json(context)),
      http.get(apiUrl('/skills'), () =>
        HttpResponse.json({ skills: [{ id: 'a', name: 'pdf-tools', description: 'Works with PDFs', fileCount: 2, createdAt: '2026-10-12T00:00:00Z', updatedAt: '2026-10-12T00:00:00Z' }] }),
      ),
    )
    renderRoutes(routes, '/skills')
    const list = await screen.findByRole('list', { name: 'Skills 库' })
    await within(list).findByRole('link', { name: /pdf-tools/ })
    expect(within(list).getByText('2 个文件')).toBeInTheDocument()
    expect(screen.getByText('共 1 个模板')).toBeInTheDocument()
  })

  it('stats', async () => {
    server.use(http.get(apiUrl('/stats'), () => HttpResponse.json(emptyStatsFixture())), ...baseHandlers([]))
    renderRoutes(routes, '/stats')
    expect(await screen.findByRole('heading', { name: '统计', level: 1 })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: '近 7 天' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('combobox', { name: '范围' })).toHaveDisplayValue('全部项目')
  })

  it('external identities', async () => {
    server.use(http.get(apiUrl('/external-identities'), () => HttpResponse.json({ identities: [] })), ...baseHandlers([]))
    renderRoutes(routes, '/identities')
    expect(await screen.findByRole('heading', { name: /^外部身份/, level: 1 })).toBeInTheDocument()
    expect(screen.getByRole('complementary', { name: '外部身份列表' })).toBeInTheDocument()
  })
})
