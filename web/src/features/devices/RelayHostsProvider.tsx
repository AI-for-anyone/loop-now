import { useCallback, useMemo, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { deviceKeys, useRelayHosts } from '@/api/devices'
import { EMPTY_RELAY_HOSTS, RelayHostsContext } from './relay-hosts-context'

// Fetches GET /relay/hosts once for the whole authenticated console and shares the list with header switchers.
// Keeping this query in a wrapper whose children prop is unchanged (and reusing EMPTY_RELAY_HOSTS when empty)
// avoids unnecessary re-renders of the console shell and sidebar when the computer list settles or refreshes.
export function RelayHostsProvider({ children }: { children: ReactNode }) {
  const client = useQueryClient()
  const relayHosts = useRelayHosts()

  const rawHosts = relayHosts.data?.hosts
  const hosts = rawHosts && rawHosts.length > 0 ? rawHosts : EMPTY_RELAY_HOSTS
  const refresh = useCallback(() => {
    void client.refetchQueries({ queryKey: deviceKeys.relayHosts })
  }, [client])

  const value = useMemo(() => ({ hosts, refresh }), [hosts, refresh])
  return <RelayHostsContext.Provider value={value}>{children}</RelayHostsContext.Provider>
}
