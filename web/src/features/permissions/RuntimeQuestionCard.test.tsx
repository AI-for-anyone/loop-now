import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { expect, it } from 'vitest'
import { apiUrl, makePermissionRequest } from '@/test/api'
import { server } from '@/test/server'
import { ApprovalDock } from './ApprovalDock'

function open() {
  const bodies: unknown[] = []
  const request = makePermissionRequest({ kind: 'question', question: { questions: [
    { id: 'color', question: 'Color?', multiSelect: false, allowOther: false, options: [{ id: 'r', label: 'Red' }, { id: 'b', label: 'Blue' }] },
    { id: 'size', question: 'Sizes?', multiSelect: true, allowOther: true, options: [
      { id: 's', label: '（推荐）Small' }, { id: 'l', label: 'Large' }, // check-english: zh (Chinese recommendation prefix)
    ] },
  ] } })
  server.use(http.post(apiUrl(`/permission-requests/${request.id}/answer`), async ({ request: sent }) => {
    const body = await sent.json()
    bodies.push(body)
    return HttpResponse.json({ ...request, state: 'rejected' })
  }))
  render(<ApprovalDock requests={[request]} agentName="helper" />)
  return bodies
}

it('replaces one choice and combines multiple choices with a written answer', async () => {
  const bodies = open()
  const submit = screen.getByRole('button', { name: 'Submit' })
  expect(submit).toBeDisabled()
  for (const name of ['Red', 'Blue', 'Small Recommended', 'Large']) await userEvent.click(screen.getByRole('button', { name }))
  expect(screen.getByRole('button', { name: 'Red' })).toHaveAttribute('aria-pressed', 'false')
  await userEvent.type(screen.getByRole('textbox'), 'Custom')
  expect(bodies).toEqual([])
  await userEvent.click(submit)
  await waitFor(() => expect(bodies).toEqual([{ decision: 'approve', answers: [{ id: 'color', selected: ['b'] }, { id: 'size', selected: ['s', 'l'], other: 'Custom' }] }]))
})

it('skips without sending a partial draft', async () => {
  const bodies = open()
  await userEvent.click(screen.getByText('Blue'))
  await userEvent.click(screen.getByText('Skip'))
  expect(await screen.findByRole('status')).toHaveTextContent('Skipped')
  expect(bodies).toEqual([{ decision: 'reject' }])
})
