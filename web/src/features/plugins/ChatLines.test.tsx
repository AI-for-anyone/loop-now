import { render, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import type { Schemas } from '@/api/client'
import { InboxReminderLine } from '@/features/chat/InboxReminder'
import { partyDisplay } from '@/features/inbox/participants'
import { apiUrl } from '@/test/api'
import { renderChat } from '@/test/chat'

const pluginParty = (overrides: Partial<Schemas['InboxParticipant']> = {}): Schemas['InboxParticipant'] => ({
  kind: 'plugin',
  id: null,
  address: 'plugin:lark-notify/lark',
  name: 'Lark notifications',
  deleted: false,
  pluginId: 'lark-notify',
  channelId: 'lark',
  ...overrides,
})

describe('/ commands in the chat', () => {
  it('a command claimed by a plugin: the plugin reply shows as a one-line note, not as a sent message, and the input is cleared', async () => {
    const { user } = await renderChat({
      handlers: [http.post(apiUrl('/agents/:agentId/messages'), () => HttpResponse.json({ handled: true, source: 'plugin', command: '', plugin: 'webhook', reply: 'Sent 9 events in the last 24 hours, 0 failed.' }))],
    })
    const box = screen.getByRole('textbox', { name: 'Message' })
    await user.type(box, '/webhook status')
    await user.click(screen.getByRole('button', { name: 'Send' }))
    const command = await waitFor(() => document.querySelector('[data-console-command]') as HTMLElement)
    expect(command).toHaveTextContent('/webhook status')
    expect(command).toHaveTextContent('Plugin webhook handled this command')
    expect(command).toHaveTextContent('Sent 9 events in the last 24 hours, 0 failed.')
    expect(box).toHaveValue('')
    // It did not turn into a "sent by you" message bubble: the command text appears only in this one-line note.
    const shown = within(screen.getByRole('log')).getAllByText('/webhook status')
    expect(shown).toHaveLength(1)
    expect(shown[0].closest('[data-console-command]')).toBe(command)
  })
})

describe('Senders from a plugin channel', () => {
  it('the title reads "Plugin · name" and is marked when the plugin is uninstalled', () => {
    expect(partyDisplay(pluginParty())).toEqual({ title: 'Plugin · Lark notifications', deleted: null, address: 'plugin:lark-notify/lark' })
    expect(partyDisplay(pluginParty({ deleted: true, name: 'Uninstalled plugin' }))).toEqual({ title: 'Plugin · lark-notify', deleted: 'Uninstalled', address: 'plugin:lark-notify/lark' })
  })

  it('the platform stamp keeps the small plugin tag in its sentence and does not treat it as an external identity', () => {
    render(<InboxReminderLine at="2026-10-27T04:41:00Z" agentName="leader" sender={pluginParty()} preview="Someone @-mentioned you in a Lark group" />)
    const note = screen.getByRole('note', { name: 'Message from Plugin · Lark notifications' })
    const chip = within(note).getByText('Plugin · Lark notifications').parentElement!
    expect(chip).toHaveAttribute('title', 'plugin:lark-notify/lark')
    expect(note.querySelector('[data-stamp-sentence]')).toHaveTextContent(/^Message from Plugin · Lark notifications$/u)
    expect(note.querySelector('[data-stamp-sentence]')?.contains(chip)).toBe(true)
    expect(note).not.toHaveTextContent('Lark group')
  })
})
