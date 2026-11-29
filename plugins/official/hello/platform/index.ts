// Platform side: runs in the plugin host. register only registers things;
// the host cancels these registrations automatically when the plugin is disabled.

import type { PluginAPI } from '@loop-now/plugin-sdk'

export default function register(api: PluginAPI) {
  api.on('run.ended', (event, ctx) => {
    // The project's greeting (x-scope: project) is layered over the global one.
    const { greeting } = api.config.get<{ greeting?: unknown }>(ctx.projectId)
    const word = typeof greeting === 'string' && greeting !== '' ? greeting : 'Hello'
    const tokens = event.tokens ? `, ${event.tokens.total} tokens` : ''
    api.log.info(`${word}! Agent ${ctx.agentId ?? '(platform)'} finished a run: ${event.status}${tokens}`)
  })
}
