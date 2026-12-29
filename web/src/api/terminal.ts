import { useCallback } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { config } from '@/config'
import { api, ApiError, call, type Schemas } from './client'
import { deviceKeys } from './devices'

export const terminalKeys = {
  access: ['terminal-access'] as const,
  settings: ['terminal-settings'] as const,
  usage: ['terminal-usage'] as const,
  list: ['terminals'] as const,
}

// Whether this console may use the terminal now, and why not: the Terminal page and its sidebar entry follow it.
export function useTerminalAccess(enabled = true) {
  return useQuery({
    queryKey: terminalKeys.access,
    queryFn: () => call(api.GET('/terminal-access')),
    refetchOnWindowFocus: true,
    staleTime: 10_000,
    retry: false,
    enabled,
  })
}

export function useTerminalSettings(enabled = true) {
  return useQuery({
    queryKey: terminalKeys.settings,
    queryFn: () => call(api.GET('/terminal-settings')),
    refetchOnWindowFocus: true,
    enabled,
  })
}

export function useUpdateTerminalSettings() {
  const client = useQueryClient()
  return useMutation<Schemas['TerminalSettings'], ApiError, Schemas['TerminalSettingsUpdate']>({
    mutationFn: (body) => call(api.PUT('/terminal-settings', { body })),
    onSuccess: (settings) => {
      client.setQueryData(terminalKeys.settings, settings)
      void client.invalidateQueries({ queryKey: terminalKeys.access })
      void client.invalidateQueries({ queryKey: terminalKeys.list })
      void client.invalidateQueries({ queryKey: terminalKeys.usage })
    },
  })
}

export function useTerminalUsage(enabled = true) {
  return useQuery({
    queryKey: terminalKeys.usage,
    queryFn: () => call(api.GET('/terminal-usage')),
    refetchOnWindowFocus: true,
    enabled,
  })
}

// The terminals: running ones keep "last used" and the number of consoles attached, so the list is read again now and then while shown.
export function useTerminals(enabled = true, refetchInterval: number | false = 15_000) {
  return useQuery({
    queryKey: terminalKeys.list,
    queryFn: () => call(api.GET('/terminals')),
    refetchOnWindowFocus: true,
    refetchInterval,
    retry: false,
    enabled,
  })
}

const replaceTerminal = (list: Schemas['TerminalList'] | undefined, terminal: Schemas['Terminal']): Schemas['TerminalList'] | undefined => {
  if (!list) return list
  const found = list.terminals.some((item) => item.id === terminal.id)
  return { ...list, terminals: found ? list.terminals.map((item) => (item.id === terminal.id ? terminal : item)) : [...list.terminals, terminal] }
}

export function useCreateTerminal() {
  const client = useQueryClient()
  return useMutation<Schemas['Terminal'], ApiError, Schemas['TerminalCreate']>({
    mutationFn: (body) => call(api.POST('/terminals', { body })),
    onSuccess: (terminal) => {
      client.setQueryData<Schemas['TerminalList']>(terminalKeys.list, (current) => replaceTerminal(current, terminal))
      void client.invalidateQueries({ queryKey: terminalKeys.list })
    },
  })
}

const starting = new Map<string, Promise<Schemas['Terminal']>>()

// The terminal of an Agent: the preferred one if it still runs, else another one opened for this Agent that runs, else a new one, in the
// Agent's working folder. The list is read again first, because a shell may have ended meanwhile. Asked again while a new one starts, it
// is that one: there are never two.
export function useAgentTerminal() {
  const client = useQueryClient()
  const { mutateAsync: create } = useCreateTerminal()
  return useCallback(
    (agentId: string, preferred: string | null): Promise<Schemas['Terminal']> => {
      const find = async () => {
        const { terminals } = await client.fetchQuery({ queryKey: terminalKeys.list, queryFn: () => call(api.GET('/terminals')), staleTime: 0 })
        const running = terminals.filter((item) => item.agentId === agentId && item.state === 'running')
        return running.find((item) => item.id === preferred) ?? running[0] ?? (await create({ agentId }))
      }
      const under = starting.get(agentId) ?? find().finally(() => starting.delete(agentId))
      starting.set(agentId, under)
      return under
    },
    [client, create],
  )
}

export function useRenameTerminal() {
  const client = useQueryClient()
  return useMutation<Schemas['Terminal'], ApiError, { terminalId: string; name: string | null }>({
    mutationFn: ({ terminalId, name }) => call(api.PATCH('/terminals/{terminalId}', { params: { path: { terminalId } }, body: { name } })),
    onSuccess: (terminal) => client.setQueryData<Schemas['TerminalList']>(terminalKeys.list, (current) => replaceTerminal(current, terminal)),
  })
}

// Closing a running terminal ends it (the server answers once its shell has ended); closing an ended one takes it off the list.
export function useCloseTerminal() {
  const client = useQueryClient()
  return useMutation<void, ApiError, string>({
    mutationFn: async (terminalId) => {
      await call(api.DELETE('/terminals/{terminalId}', { params: { path: { terminalId } } }))
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: terminalKeys.list })
      void client.invalidateQueries({ queryKey: terminalKeys.usage })
    },
  })
}

export function useSetDeviceTerminalPermission() {
  const client = useQueryClient()
  return useMutation<Schemas['Device'], ApiError, { deviceId: string } & Schemas['DeviceTerminalPermission']>({
    mutationFn: ({ deviceId, ...body }) => call(api.PUT('/devices/{deviceId}/terminal-permission', { params: { path: { deviceId } }, body })),
    onSuccess: (updated) => {
      client.setQueryData<Schemas['DeviceList']>(deviceKeys.devices, (current) =>
        current ? { devices: current.devices.map((item) => (item.id === updated.id ? updated : item)) } : current,
      )
      void client.invalidateQueries({ queryKey: terminalKeys.usage })
    },
  })
}

// The attach WebSocket's address: the API base resolved against the page (it is relative when the server serves the console), with ws(s).
export function terminalAttachUrl(terminalId: string, base = config.apiBase, page = typeof window !== 'undefined' ? window.location.href : 'http://localhost/'): string {
  const url = new URL(`${base.replace(/\/+$/, '')}/terminals/${encodeURIComponent(terminalId)}/attach`, page)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return url.href
}
