import { render, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import type { Schemas } from '@/api/client'
import { apiUrl, errorBody, makeAgent, makeMessage, makePermissionRequest, makeRun, makeStatus } from '@/test/api'
import { renderChat } from '@/test/chat'
import { agentParty, consoleParty, makeInboxMessage } from '@/test/inbox'
import { createTestQueryClient } from '@/test/render'
import { QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { buildSteps } from '@/features/chat/timeline-steps'
import { runtimeName, withCodex } from '@/test/runtimes'
import { QuestionChoices } from '@/features/console-inbox/ConsoleMessage'

const agent = makeAgent({ name: 'Coordinator', model: { provider: 'claude-code', modelId: 'opus' }, runtime: 'claude-code', permissionMode: 'supervised' })
const running = makeRun({ status: 'running', endedAt: null })
const push = makePermissionRequest({ agentId: agent.id, runId: running.id, title: 'Run git push origin main', detail: 'git push origin main --force-with-lease' })
const edit = makePermissionRequest({ agentId: agent.id, runId: running.id, kind: 'file_change', title: 'Edit MAIN.md', detail: '-old\n+new' })

const snapshot = (requests: Schemas['PermissionRequest'][]) => ({ status: makeStatus(agent.id, { busy: true, currentRun: running, permissionRequests: requests }), currentText: 'Pushing first.', queuedRuns: [], queueItems: [] })

// Records answers; each answers as the given function says.
function answers(reply: (body: Schemas['PermissionAnswer'], id: string) => Response) {
  const calls: { id: string; body: Schemas['PermissionAnswer'] }[] = []
  return {
    calls,
    handler: http.post(apiUrl('/permission-requests/:id/answer'), async ({ params, request }) => {
      const body = (await request.json()) as Schemas['PermissionAnswer']
      calls.push({ id: String(params.id), body })
      return reply(body, String(params.id))
    }),
  }
}

// The request on top of the message box; the others wait behind it.
const dock = () => {
  const el = document.querySelector<HTMLElement>('[data-box-ask] [data-permission-request]')
  if (!el) throw new Error('nothing waits on the message box')
  return el
}
const box = () => screen.getByRole('textbox', { name: 'Message' })
const sameList = (request: Schemas['PermissionRequest']) => (body: Schemas['PermissionAnswer']) =>
  HttpResponse.json({ ...request, state: body.decision === 'reject' ? 'rejected' : 'approved', reason: body.reason ?? null, answeredAt: '2026-10-12T08:01:00Z' })

describe('Approving in the chat', () => {
  it('the first waiting request is one block with the message box, with the command; the reply that asked only points down to it', async () => {
    const { emit } = await renderChat({ agent, messages: [makeMessage({ text: 'Push and update MAIN.md', run: running })] })
    await emit('snapshot', snapshot([push, edit]))
    expect(within(dock()).getByRole('heading', { name: 'Wants to run a command 1 / 2' })).toBeInTheDocument()
    expect(within(dock()).getByText('git push origin main --force-with-lease')).toBeInTheDocument()
    expect(within(dock()).queryByText(/^Run git push/)).toBeNull() // the title only says the command again
    expect(document.querySelector('[data-agent-status]')).toHaveTextContent('Waiting for your approval')
    expect(dock().closest('[data-chat-input]')).toContainElement(box())
    expect(box()).toHaveAttribute('placeholder', 'Not this? Tell it what to do instead')
    const log = screen.getByRole('log')
    expect(log.querySelectorAll('[data-approval-pointer]')).toHaveLength(1)
    expect(log.querySelector('[data-permission-request]')).toBeNull()
  })

  it('the face above the reply waits with it, works again once it is answered, and rests when the reply has ended', async () => {
    const { emit } = await renderChat({ agent, messages: [makeMessage({ text: 'Push', run: running })] })
    const mood = () => within(screen.getByRole('log')).getByRole('article', { name: 'Agent' }).querySelector('[data-agent-face]')?.getAttribute('data-mood')
    await emit('snapshot', snapshot([push]))
    expect(mood()).toBe('wait')
    await emit('snapshot', snapshot([]))
    expect(mood()).toBe('busy')
    await emit('run.ended', { run: { ...running, status: 'completed', endedAt: '2026-10-12T08:02:00Z' }, message: makeMessage({ role: 'assistant', text: 'Pushed.', run: { ...running, status: 'completed', endedAt: '2026-10-12T08:02:00Z' } }) })
    expect(mood()).toBe('idle')
  })

  it('Approve answers the request and the block says so; the next one follows once the list drops it', async () => {
    const api = answers(sameList(push))
    const { user, emit } = await renderChat({ agent, messages: [makeMessage({ text: 'Go', run: running })], handlers: [api.handler] })
    await emit('snapshot', snapshot([push, edit]))
    await user.click(within(dock()).getByRole('button', { name: 'Approve' }))
    await waitFor(() => expect(api.calls).toEqual([{ id: push.id, body: { decision: 'approve' } }]))
    const outcome = await within(dock()).findByRole('status')
    expect(outcome).toHaveTextContent('Approved')
    expect(outcome).toHaveFocus()
    await emit('permission_requests.updated', { requests: [edit] })
    expect(within(dock()).getByRole('heading', { name: 'Wants to edit files' })).toBeInTheDocument()
  })

  it('text sent from the box rejects the request with that text, and says so while it is written', async () => {
    const api = answers(sameList(push))
    const { user, emit, sent } = await renderChat({ agent, messages: [makeMessage({ text: 'Go', run: running })], handlers: [api.handler] })
    await emit('snapshot', snapshot([push]))
    expect(screen.queryByText('Sending rejects it and tells the Agent this')).toBeNull()
    await user.type(box(), 'Wait until I read the diff')
    expect(screen.getByText('Sending rejects it and tells the Agent this')).toBeInTheDocument()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(api.calls).toEqual([{ id: push.id, body: { decision: 'reject', reason: 'Wait until I read the diff' } }]))
    await waitFor(() => expect(box()).toHaveValue(''))
    expect(sent).toEqual([])
  })

  it('a message that was being written when the request came stays an ordinary message', async () => {
    const api = answers(sameList(push))
    const posts: unknown[] = []
    const { user, emit } = await renderChat({ agent, messages: [makeMessage({ text: 'Go', run: running })], handlers: [api.handler, http.post(apiUrl(`/agents/${agent.id}/messages`), async ({ request }) => { posts.push(await request.json()); return HttpResponse.json({}, { status: 500 }) })] })
    await user.type(box(), 'Also look at the README')
    await emit('snapshot', snapshot([push]))
    expect(screen.queryByText('Sending rejects it and tells the Agent this')).toBeNull()
    await user.type(box(), '{Enter}')
    await waitFor(() => expect(posts).toEqual([expect.objectContaining({ text: 'Also look at the README' })]))
    expect(api.calls).toEqual([])
  })

  it('a rejection that fails says so on the block and keeps the text', async () => {
    const api = answers(() => HttpResponse.json(errorBody('internal_error', 'The database is locked'), { status: 500 }))
    const { user, emit } = await renderChat({ agent, messages: [makeMessage({ text: 'Go', run: running })], handlers: [api.handler] })
    await emit('snapshot', snapshot([push]))
    await user.type(box(), 'Not on main{Enter}')
    expect(await within(dock()).findByRole('alert')).toBeInTheDocument()
    expect(box()).toHaveValue('Not on main')
    expect(within(dock()).getByRole('button', { name: 'Approve' })).toBeEnabled()
  })

  it('where the runtime is not told a reason, the box stays an ordinary message box; Pi and Claude Code are told it', async () => {
    const codex = makePermissionRequest({ agentId: agent.id, runId: running.id, runtime: 'codex', title: 'npm publish' })
    const pi = makePermissionRequest({ agentId: agent.id, runId: running.id, runtime: 'pi', title: 'Run make deploy' })
    const { emit } = await renderChat({ agent, messages: [makeMessage({ text: 'Go', run: running })], handlers: [http.get(apiUrl('/runtime-definitions'), () => HttpResponse.json(withCodex()))] })
    await emit('snapshot', snapshot([codex]))
    expect(within(dock()).getByRole('button', { name: 'Reject' })).toBeInTheDocument()
    expect(box()).not.toHaveAttribute('placeholder', 'Not this? Tell it what to do instead')
    await emit('permission_requests.updated', { requests: [pi] })
    expect(box()).toHaveAttribute('placeholder', 'Not this? Tell it what to do instead')
  })

  it('answered elsewhere first (the Inbox): 409 shows how it was answered, not an error', async () => {
    const api = answers(() => HttpResponse.json(errorBody('permission_request_answered', 'Already answered.', { details: { request: { ...push, state: 'rejected', reason: 'Not now', answeredAt: '2026-10-12T08:01:00Z' } } }), { status: 409 }))
    const { user, emit } = await renderChat({ agent, messages: [makeMessage({ text: 'Go', run: running })], handlers: [api.handler] })
    await emit('snapshot', snapshot([push]))
    await user.click(within(dock()).getByRole('button', { name: 'Approve' }))
    expect(await within(dock()).findByRole('status')).toHaveTextContent('Answered elsewhere: Rejected')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a request answered or cancelled leaves the box, and the pointer goes with the last one', async () => {
    const { emit } = await renderChat({ agent, messages: [makeMessage({ text: 'Go', run: running })] })
    await emit('snapshot', snapshot([push, edit]))
    await emit('permission_requests.updated', { requests: [edit] })
    expect(dock()).toHaveAttribute('data-permission-request', edit.id)
    expect(screen.queryByText('git push origin main --force-with-lease')).toBeNull()
    await emit('permission_requests.updated', { requests: [] })
    await waitFor(() => expect(document.querySelector('[data-box-ask], [data-approval-pointer]')).toBeNull())
  })

  it('the approval question the Agent sent the console is the block on the box, not a second message in the chat', async () => {
    const asked = makeInboxMessage({ from: agentParty(agent), to: consoleParty, text: 'git push origin main', question: { kind: 'permission', permissionRequestId: push.id, options: [], expiresAt: '2026-12-01T00:00:00Z', state: 'open', answer: null } })
    const plain = makeInboxMessage({ from: agentParty(agent), to: consoleParty, text: 'FYI: the build is green' })
    const { emit } = await renderChat({
      agent,
      messages: [makeMessage({ text: 'Go', run: running })],
      handlers: [http.get(apiUrl(`/agents/${agent.id}/console-messages`), () => HttpResponse.json({ messages: [asked, plain], nextCursor: null }))],
    })
    await emit('snapshot', snapshot([push]))
    expect(await screen.findByText('FYI: the build is green')).toBeInTheDocument()
    expect(screen.queryByText('git push origin main')).toBeNull()
    expect(screen.getAllByText('git push origin main --force-with-lease')).toHaveLength(1)
  })

  it('file changes render colored diff lines with real characters; commands, tools and JSON fallbacks stay plain', async () => {
    const htmlEdit = makePermissionRequest({
      agentId: agent.id,
      runId: running.id,
      kind: 'file_change',
      title: 'Edit /w/site/index.html',
      detail: [
        '/w/site/index.html',
        'Replaces every occurrence',
        '@@ Edit 1 of 2',
        '       <g class="wing">',
        '-        <path d="M0 0"/>',
        '+        <path d="M0 0 L4 4"/>',
        '       </g>',
        '',
        '/w/site/new.html',
        'New file',
        '+<p>Tom & Jerry</p>',
        '+',
        '+- not a removal',
      ].join('\n'),
    })
    const cmd = makePermissionRequest({
      agentId: agent.id,
      runId: running.id,
      kind: 'command',
      title: 'Run curl',
      detail: '-s https://example.test/?a=1&b=<2>\n+plain line',
    })
    const tool = makePermissionRequest({
      agentId: agent.id,
      runId: running.id,
      kind: 'tool',
      title: 'search',
      detail: '{\n  "query": "<tag> & other"\n}',
    })
    const fallback = makePermissionRequest({
      agentId: agent.id,
      runId: running.id,
      kind: 'file_change',
      title: 'Edit /w/unknown',
      detail: '{\n  "file_path": "/w/unknown",\n  "patch": "<x>"\n}',
    })
    const { emit } = await renderChat({ agent, messages: [makeMessage({ text: 'Update site', run: running })] })
    await emit('snapshot', snapshot([htmlEdit]))
    const diffPre = dock().querySelector('pre[data-diff]') as HTMLElement
    expect(diffPre).toHaveClass('bg-diff-bg', 'font-mono', 'whitespace-pre-wrap')
    const lines = [...diffPre.querySelectorAll('[data-diff-line]')]
    expect(lines.map((el) => [el.getAttribute('data-diff-line'), el.textContent])).toEqual([
      ['path', '/w/site/index.html'],
      ['note', 'Replaces every occurrence'],
      ['hunk', '@@ Edit 1 of 2'],
      ['context', '       <g class="wing">'],
      ['remove', '-        <path d="M0 0"/>'],
      ['add', '+        <path d="M0 0 L4 4"/>'],
      ['context', '       </g>'],
      ['blank', ''],
      ['path', '/w/site/new.html'],
      ['note', 'New file'],
      ['add', '+<p>Tom & Jerry</p>'],
      ['add', '+'],
      ['add', '+- not a removal'],
    ])
    expect(lines[4]).toHaveClass('bg-diff-del-bg', 'text-diff-del-fg', 'border-l-diff-del-fg')
    expect(lines[5]).toHaveClass('bg-diff-add-bg', 'text-diff-add-fg', 'border-l-diff-add-fg')
    expect(lines[12]).toHaveClass('bg-diff-add-bg', 'text-diff-add-fg')
    expect(lines[2]).toHaveClass('bg-diff-hunk-bg', 'text-diff-hunk-fg')
    expect(lines[1]).toHaveClass('text-diff-muted')

    for (const request of [cmd, tool, fallback]) {
      await emit('permission_requests.updated', { requests: [request] })
      const pre = dock().querySelector('pre') as HTMLElement
      expect(pre).not.toHaveAttribute('data-diff')
      expect(pre.querySelector('[data-diff-line]')).toBeNull()
      // The block gives it its own ground, so also the text for that ground: a skin's code text can be white.
      expect(pre.closest('[class*="[&_pre]:bg-surface-well"]')).toHaveClass('[&_pre:not([data-diff])]:text-ink')
      if (request === tool) expect(pre).toHaveTextContent('"query": "<tag> & other"')
    }
  })

  it('a long file edit scrolls inside the block, and the buttons stay outside of what scrolls', async () => {
    const longDetail = [
      '/w/site/long.html',
      ...Array.from({ length: 40 }, (_, i) => `-<li>old item ${i + 1}</li>`),
      ...Array.from({ length: 40 }, (_, i) => `+<li>new item ${i + 1}</li>`),
      '… 120 more lines not shown',
    ].join('\n')
    const longEdit = makePermissionRequest({
      agentId: agent.id,
      runId: running.id,
      kind: 'file_change',
      title: 'Edit /w/site/long.html',
      detail: longDetail,
    })
    const { emit } = await renderChat({ agent, messages: [makeMessage({ text: 'Rewrite list', run: running })] })
    await emit('snapshot', snapshot([longEdit]))
    const diffPre = dock().querySelector('pre[data-diff]') as HTMLElement
    expect(diffPre.querySelectorAll('[data-diff-line="remove"]')).toHaveLength(40)
    expect(diffPre.querySelectorAll('[data-diff-line="add"]')).toHaveLength(40)
    const clippedNote = within(diffPre).getByText('… 120 more lines not shown')
    expect(clippedNote).toHaveAttribute('data-diff-line', 'note')
    expect(clippedNote).toHaveClass('text-diff-muted')
    const scroller = diffPre.closest('.overflow-y-auto') as HTMLElement
    expect(scroller).toHaveClass('max-h-[min(240px,32dvh)]')
    expect(scroller).not.toContainElement(within(dock()).getByRole('button', { name: 'Approve' }))
  })

  it('a browser action says what it does on which page, and “Allow on this site” answers approve_site', async () => {
    const click = makePermissionRequest({
      agentId: agent.id,
      runId: running.id,
      kind: 'tool',
      title: 'Chrome: click button "Publish" on creator.example',
      detail: 'click ref=e42 button "Publish"\non https://creator.example/publish',
      browser: { action: 'click', target: 'Publish', site: 'creator.example', pageTitle: 'Creator studio' },
    })
    const api = answers(sameList(click))
    const { user, emit } = await renderChat({ agent, messages: [makeMessage({ text: 'Publish it', run: running })], handlers: [api.handler] })
    await emit('snapshot', snapshot([click]))
    expect(within(dock()).getByRole('heading', { name: 'Coordinator wants to click “Publish”' })).toBeInTheDocument()
    expect(within(dock()).getByText('Site: creator.example · Creator studio')).toBeInTheDocument()
    expect(within(dock()).getByText(/click ref=e42 button "Publish"/)).toBeInTheDocument()
    expect(within(dock()).getByRole('button', { name: 'Allow' })).toBeInTheDocument()
    expect(within(dock()).getByRole('button', { name: 'Reject' })).toBeInTheDocument()
    await user.click(within(dock()).getByRole('button', { name: 'Allow on this site' }))
    await waitFor(() => expect(api.calls).toEqual([{ id: click.id, body: { decision: 'approve_site' } }]))
    expect(await within(dock()).findByRole('status')).toHaveTextContent('Approved')
  })

  it('an upload says which files go to which site', async () => {
    const upload = makePermissionRequest({
      agentId: agent.id,
      runId: running.id,
      kind: 'tool',
      title: 'Chrome: upload clip.mp4 (2.4 MB) to creator.example',
      detail: 'upload_file into button "Upload video" (ref=e5)\nfiles:\n/Users/me/Movies/clip.mp4 (2.4 MB)\nto creator.example, on https://creator.example/publish',
      browser: { action: 'upload', target: 'clip.mp4 (2.4 MB)', site: 'creator.example', pageTitle: 'Creator studio' },
    })
    const { emit } = await renderChat({ agent, messages: [makeMessage({ text: 'Post the video', run: running })] })
    await emit('snapshot', snapshot([upload]))
    expect(within(dock()).getByRole('heading', { name: 'Coordinator wants to upload clip.mp4 (2.4 MB)' })).toBeInTheDocument()
    expect(within(dock()).getByText(/^Site: creator\.example/)).toBeInTheDocument()
    expect(within(dock()).getByText(/\/Users\/me\/Movies\/clip\.mp4 \(2\.4 MB\)/)).toBeInTheDocument()
    expect(within(dock()).getByRole('button', { name: 'Allow on this site' })).toBeInTheDocument()
  })

  it('a request that is not a browser action has no “Allow on this site”', async () => {
    const { emit } = await renderChat({ agent, messages: [makeMessage({ text: 'Push', run: running })] })
    await emit('snapshot', snapshot([push]))
    expect(within(dock()).queryByRole('button', { name: 'Allow on this site' })).toBeNull()
  })
})

describe('Imported history in the chat', () => {
  it('the turns copied from the terminal come first under their divider, without a run record; the Agent’s own follow', async () => {
    const copied = (text: string, reply: string) => {
      const run = makeRun({ usageReported: false })
      return [makeMessage({ text, run, origin: 'imported' }), makeMessage({ role: 'assistant', text: reply, run, origin: 'imported' })]
    }
    const own = makeRun()
    await renderChat({
      agent,
      messages: [...copied('Read MAIN.md', 'Done reading.'), ...copied('Is it merged?', 'Yes, PR #83.'), makeMessage({ text: 'Start the import work', run: own }), makeMessage({ role: 'assistant', text: 'Dispatched.', run: own })],
    })
    const log = screen.getByRole('log')
    const separators = within(log).getAllByRole('separator')
    expect(separators.map((line) => line.getAttribute('aria-label'))).toEqual(['Imported history, copied from the terminal conversation', 'Continued in Loop Now from here'])
    const order = (el: Element) => Array.from(log.querySelectorAll('[role=separator], [data-run-id]')).indexOf(el.closest('[role=separator], [data-run-id]')!)
    expect(order(separators[0])).toBeLessThan(order(screen.getByText('Read MAIN.md')))
    expect(order(screen.getByText('Yes, PR #83.'))).toBeLessThan(order(separators[1]))
    expect(order(separators[1])).toBeLessThan(order(screen.getByText('Dispatched.')))
    // Only the Agent's own turn has a run record.
    expect(within(log).getAllByRole('button', { name: /^Run log/ })).toHaveLength(1)
  })
})

describe('Imported history at a page edge', () => {
  it('an imported turn whose prompt is on an older page still counts as imported', async () => {
    const run = makeRun({ usageReported: false })
    const own = makeRun()
    await renderChat({ agent, hasMore: true, messages: [makeMessage({ role: 'assistant', text: 'Yes, PR #83.', run, origin: 'imported' }), makeMessage({ text: 'Go on', run: own }), makeMessage({ role: 'assistant', text: 'Going.', run: own })] })
    const log = screen.getByRole('log')
    expect(within(log).getAllByRole('separator').map((line) => line.getAttribute('aria-label'))).toEqual(['Continued in Loop Now from here'])
    expect(within(log).getAllByRole('button', { name: /^Run log/ })).toHaveLength(1)
  })
})

describe('Approvals elsewhere', () => {
  it('the Inbox marks an approval question', () => {
    const message = makeInboxMessage({ from: agentParty(agent), to: consoleParty, text: 'git push', question: { kind: 'permission', permissionRequestId: push.id, options: [{ id: 'approve', label: 'Approve' }, { id: 'reject', label: 'Reject' }], expiresAt: '2026-12-01T00:00:00Z', state: 'open', answer: null } })
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <MemoryRouter>
          <QuestionChoices message={message} />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect(screen.getByText('Asks for approval: answering approves or rejects; a typed reason rejects it')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Approve' })).toBeEnabled()
  })

  it('an approval question whose request was cancelled reads as cancelled, not as expired at a time', () => {
    const message = makeInboxMessage({ from: agentParty(agent), to: consoleParty, text: 'git push', question: { kind: 'permission', permissionRequestId: push.id, options: [{ id: '1', label: 'Approve' }, { id: '2', label: 'Reject' }], expiresAt: '2026-12-01T00:00:00Z', state: 'expired', answer: null } })
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <MemoryRouter>
          <QuestionChoices message={message} />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect(screen.getByText('Cancelled: the reply ended before it was answered')).toBeInTheDocument()
    expect(screen.queryByText(/^Expires/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled()
  })

  it('the run record keeps what was asked and how it was answered', () => {
    const steps = buildSteps(null, [
      { type: 'permission_request', at: '2026-10-12T08:00:00Z', requestId: 'r1', kind: 'command', title: 'git push', state: 'rejected', answeredAt: '2026-10-12T08:00:30Z', answeredVia: 'this_computer', reason: 'Not now', manage: null },
      { type: 'permission_request', at: '2026-10-12T08:01:00Z', requestId: 'r2', kind: 'file_change', title: 'Edit MAIN.md', state: 'cancelled', answeredAt: '2026-10-12T08:02:00Z', answeredVia: null, reason: 'reply_stopped', manage: null },
    ], runtimeName)
    expect(steps.map((step) => [step.label, step.detail, step.lines, step.tone])).toEqual([
      ['Asked for approval to run a command', 'git push', ['Rejected · Reason: Not now'], 'fail'],
      ['Asked for approval to change a file', 'Edit MAIN.md', ['Cancelled · the reply was stopped'], 'neutral'],
    ])
  })
})
