import { createContext, useContext } from 'react'
import type { Schemas } from '@/api/client'

export interface RelayHostsControl {
  hosts: readonly Schemas['RelayHost'][]
  refresh: () => void
}

export const EMPTY_RELAY_HOSTS: readonly Schemas['RelayHost'][] = []

export const RelayHostsContext = createContext<RelayHostsControl>({
  hosts: EMPTY_RELAY_HOSTS,
  refresh: () => {},
})

export function useRelayHostsContext(): RelayHostsControl {
  return useContext(RelayHostsContext)
}

export function hasOtherComputers(hosts: readonly Schemas['RelayHost'][]): boolean {
  return hosts.some((host) => !host.self)
}
