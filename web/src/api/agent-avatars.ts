import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { config } from '@/config'
import { AGENT_COLORS, AGENT_KINDS } from '@/lib/avatar'
import { api, call, deviceAuth, type Schemas } from './client'

export type ChosenAvatar = Schemas['AgentAvatar']
export type AgentFace = Schemas['AgentFace']

const KEY = ['agent-avatars'] as const
export const AVATARS_STORAGE_KEY = 'loop-now.agent-avatars'
const REFRESH_MS = 60_000

function isChosen(value: unknown): value is ChosenAvatar {
  if (typeof value !== 'object' || value === null) return false
  const { agentId, face, picture } = value as Partial<ChosenAvatar>
  if (typeof agentId !== 'string') return false
  if (picture) return typeof picture.version === 'string'
  return Boolean(face && AGENT_KINDS.includes(face.kind) && AGENT_COLORS.includes(face.color))
}

// The last answer, kept in this browser: a page that starts shows the chosen avatars at once instead of the monsters they replaced.
function remembered(): ChosenAvatar[] | undefined {
  try {
    const list: unknown = JSON.parse(window.localStorage.getItem(AVATARS_STORAGE_KEY) ?? 'null')
    return Array.isArray(list) ? list.filter(isChosen) : undefined
  } catch {
    return undefined
  }
}

function remember(list: ChosenAvatar[]) {
  try {
    window.localStorage.setItem(AVATARS_STORAGE_KEY, JSON.stringify(list))
  } catch {
    // Storage is full or off: the next start shows the monsters until the answer is there.
  }
}

// The avatars that were chosen, of all Agents. No event tells about a change made elsewhere: it is asked for when the window gets the
// focus, and every minute.
export function useAgentAvatarList(): ChosenAvatar[] | undefined {
  const client = useQueryClient()
  const locked = useSyncExternalStore(deviceAuth.subscribe, deviceAuth.isUnauthenticated)
  const { data } = useQuery({
    queryKey: KEY,
    queryFn: async ({ signal }) => (await call(api.GET('/agent-avatars', { signal }))).avatars,
    initialData: remembered,
    initialDataUpdatedAt: 0,
    refetchInterval: REFRESH_MS,
    enabled: !locked,
  })
  useEffect(() => {
    if (data) remember(data)
  }, [data])
  useEffect(() => {
    const refresh = () => void client.invalidateQueries({ queryKey: KEY })
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [client])
  return data
}

export const agentPictureUrl = (agentId: string, version: string) => `${config.apiBase}/agents/${encodeURIComponent(agentId)}/avatar/picture?v=${encodeURIComponent(version)}`

// What an Agent's avatar is changed to: a picture (a square), a monster, or its own monster again (null).
export type AvatarChoice = { picture: Blob } | { face: AgentFace | null }

// Changes an Agent's avatar and shows it in this window at once.
export function useSaveAgentAvatar() {
  const client = useQueryClient()
  return useCallback(async (agentId: string, choice: AvatarChoice) => {
    const params = { path: { agentId } }
    const saved = await call(
      'picture' in choice
        ? api.PUT('/agents/{agentId}/avatar/picture', { params, body: '', bodySerializer: () => choice.picture, headers: { 'Content-Type': choice.picture.type } })
        : api.PUT('/agents/{agentId}/avatar', { params, body: { face: choice.face } }),
    )
    // An answer still on its way may be from before the change.
    await client.cancelQueries({ queryKey: KEY })
    client.setQueryData<ChosenAvatar[]>(KEY, (list = []) => [...list.filter((avatar) => avatar.agentId !== agentId), ...(saved.face || saved.picture ? [saved] : [])])
  }, [client])
}

// The picture an Agent has now, to cut it anew.
export const getAgentPicture = (agentId: string, version: string, signal?: AbortSignal): Promise<Blob> =>
  call(api.GET('/agents/{agentId}/avatar/picture', { params: { path: { agentId }, query: { v: version } }, parseAs: 'blob', signal })) as Promise<unknown> as Promise<Blob>

// The picture at an address on the web. The server gets it, as a page may not read another site's picture.
export const fetchWebPicture = (url: string, signal?: AbortSignal): Promise<Blob> =>
  call(api.POST('/agent-avatars/fetch', { body: { url }, parseAs: 'blob', signal })) as Promise<unknown> as Promise<Blob>
