import { render, screen, within } from '@testing-library/react'
import { expect, it } from 'vitest'
import { agentParty, externalParty, makeIdentity } from '@/test/inbox'
import { makeAgent } from '@/test/api'
import { InboxReminderLine } from '@/features/chat/InboxReminder'

// The Chinese stamp sentence joins its parts with a full-width comma, and the deleted mark with full-width parentheses. Moved from
// src/features/chat/InboxReminder.test.tsx, which keeps the same scenarios in English.

const at = '2026-10-22T12:00:00Z'

it('says in one plain sentence who sent the message and whom it woke early', () => {
  render(<InboxReminderLine at={at} agentName="leader" sender={agentParty(makeAgent({ name: 'dev' }))} preview="128 KiB 实现已推送" wakeSleepId="00000000-0000-7000-8000-000000005003" />)
  const note = screen.getByRole('note', { name: 'dev 发来消息，提前叫醒了 leader' })
  expect(within(note).getByText('平台')).toBeInTheDocument()
  expect(note).not.toHaveTextContent(/sleep|128 KiB/u)
})

it('keeps the deleted sender label and its original parentheses', () => {
  render(<InboxReminderLine at={at} agentName="leader" sender={externalParty(makeIdentity({ name: '原发件人' }), true)} preview="原始摘要" />)
  expect(screen.getByRole('note')).toHaveAccessibleName('原发件人（已删除身份） 发来消息')
})
