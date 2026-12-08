import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, ApiError, call, type Schemas } from './client'

// Loop Now's Chrome extension and the Agents' tabs (Settings › Browser). Not pushed on a stream: read again every few seconds while the
// page is open.
export const browserKeys = { state: ['browser'] as const }

export function useBrowser(enabled = true) {
  return useQuery({
    queryKey: browserKeys.state,
    queryFn: ({ signal }) => call(api.GET('/browser', { signal })),
    refetchInterval: 3000,
    refetchOnWindowFocus: true,
    enabled,
  })
}

// "Stop all": the tabs the Agents opened close, the ones the person handed over go back to them, and browser actions in progress end.
// When it fails (the extension did not confirm, browser_stop_unconfirmed), the tabs are read again at once: some may be closed.
export function useStopBrowser() {
  const client = useQueryClient()
  return useMutation<Schemas['BrowserState'], ApiError>({
    mutationFn: () => call(api.POST('/browser/stop')),
    onSuccess: (state) => client.setQueryData(browserKeys.state, state),
    onError: () => client.invalidateQueries({ queryKey: browserKeys.state }),
  })
}

export function useCloseBrowserTab() {
  const client = useQueryClient()
  return useMutation<unknown, ApiError, number>({
    mutationFn: (tabId) => call(api.DELETE('/browser/tabs/{tabId}', { params: { path: { tabId } } })),
    onSettled: () => client.invalidateQueries({ queryKey: browserKeys.state }),
  })
}

// Takes back a tab the person handed over to an Agent: it leaves the Loop Now group and stays open.
export function useTakeBackBrowserTab() {
  const client = useQueryClient()
  return useMutation<unknown, ApiError, number>({
    mutationFn: (tabId) => call(api.POST('/browser/tabs/{tabId}/take-back', { params: { path: { tabId } } })),
    onSettled: () => client.invalidateQueries({ queryKey: browserKeys.state }),
  })
}

export function useRevokeBrowserSiteGrant() {
  const client = useQueryClient()
  return useMutation<unknown, ApiError, string>({
    mutationFn: (grantId) => call(api.DELETE('/browser/site-grants/{grantId}', { params: { path: { grantId } } })),
    onSettled: () => client.invalidateQueries({ queryKey: browserKeys.state }),
  })
}

// Shows the extension folder in this computer's file manager (only at this computer's own door).
export function useRevealBrowserExtensionFolder() {
  return useMutation<unknown, ApiError>({ mutationFn: () => call(api.POST('/browser/extension-folder/reveal')) })
}

// A one-time code the extension's popup trades for its key, for a Chrome that cannot find this Loop Now by itself (only at this
// computer's own door).
export function useCreateBrowserPairingCode() {
  return useMutation<Schemas['BrowserPairingCode'], ApiError>({ mutationFn: () => call(api.POST('/browser/pairing-codes')) })
}
