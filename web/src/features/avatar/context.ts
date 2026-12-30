import { createContext, useContext } from 'react'
import type { ChosenAvatar } from '@/api/agent-avatars'

// The avatars that were chosen, by Agent. Without a provider every Agent has the monster its id gives.
export const ChosenAvatars = createContext<ReadonlyMap<string, ChosenAvatar>>(new Map())
export const useChosenAvatar = (agentId: string): ChosenAvatar | undefined => useContext(ChosenAvatars).get(agentId)

// Opens the dialog that changes an Agent's avatar; null where there is none.
export type ChangeAvatar = (agent: { id: string; name: string }) => void
export const AvatarChanger = createContext<ChangeAvatar | null>(null)
export const useChangeAvatar = () => useContext(AvatarChanger)
