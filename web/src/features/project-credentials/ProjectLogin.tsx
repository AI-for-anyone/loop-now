import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { Schemas } from '@/api/client'
import { cancelProjectLogin, credentialKeys, invalidateProjectCredentials, projectLoginActive, readProjectLogin, startProjectLogin, useProjectLogins } from '@/api/project-credentials'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ErrorAlert } from '@/components/ErrorAlert'
import { LoginFeedback } from '@/features/agent-config/LoginFeedback'
import { reserveAuthorizationWindow } from '@/features/agent-config/authorizationWindow'
import { projectAuthorizationUrl } from './project-authorization'
import { providerName } from './provider-catalog'
import { t } from '@/i18n'
import { useProjectCredentialsAvailable } from './project-availability'
import { useDirtyForm } from '@/features/prompts/draft-navigation'
const loginErrors: Readonly<Record<string, string>> = t.config.modelLogin.errors
const copy = t.credentials.projectLogin

// Browser login for a project model account (Codex).
// On clicking log in, first open a blank window (to get past popup blockers), then navigate it once the authorization URL arrives;
// the URL must pass a strict allow-list.
export function ProjectLogin({ projectId, provider, account }: { projectId: string; provider: Schemas['ModelProvider']; account?: Schemas['ProjectCredentialAccount'] }) {
  const available = useProjectCredentialsAvailable()
  const displayName = providerName(provider.id)
  const client = useQueryClient(), collection = useProjectLogins(projectId, available)
  const [name, setName] = useState(''), [local, setLocal] = useState<Schemas['ProjectModelAuthState'] | null>(null)
  const [starting, setStarting] = useState(false), [cancelling, setCancelling] = useState(false), [blocked, setBlocked] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const busy = useRef(false), mounted = useRef(true), popup = useRef<ReturnType<typeof reserveAuthorizationWindow> | null>(null), navigated = useRef<string | null>(null)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; popup.current?.closeUnused() } }, [])
  const discovered = collection.data?.operations.find(op => op.projectId === projectId && op.provider === provider.id && op.targetAccountId === (account?.id ?? null))
  if (!local && discovered) setLocal({ operation: discovered, account: null })
  const operation = local?.operation ?? discovered
  const currentId = useRef<string | null>(null)
  useEffect(() => { currentId.current = operation?.id ?? null }, [operation?.id])
  const detail = useQuery({ queryKey: [...credentialKeys.operations(projectId), operation?.id ?? null], queryFn: ({ signal }) => readProjectLogin(projectId, operation!.id, signal), enabled: query => available && !!operation && projectLoginActive(operation) && (!query.state.data || projectLoginActive(query.state.data.operation)), refetchIntervalInBackground: true, gcTime: 0, retry: false, refetchInterval: query => query.state.data && !projectLoginActive(query.state.data.operation) ? false : 1500 })
  const state = detail.data?.operation.id === operation?.id ? detail.data : local
  const op = state?.operation ?? operation
  const active = !!op && projectLoginActive(op)
  const authorizationHref = available && active && op?.authorizationUrl && projectAuthorizationUrl(op.authorizationUrl) ? op.authorizationUrl : undefined
  const rejectedAuthorization = active && !!op?.authorizationUrl && !authorizationHref
  useDirtyForm(`project-login:${projectId}:${account?.id ?? 'new'}`, !account && !!name.trim() && !active && op?.status !== 'succeeded')
  const [cleared, setCleared] = useState<string | null>(null)
  if (op?.status === 'succeeded' && cleared !== op.id) { setCleared(op.id); setName('') }
  const observed = useRef<string | null>(null)
  useEffect(() => {
    if (op?.status === 'succeeded' && observed.current !== op.id) {
      observed.current = op.id
      void invalidateProjectCredentials(client, projectId)
      void client.invalidateQueries({ queryKey: credentialKeys.operations(projectId) })
    }
    if (op && !projectLoginActive(op)) popup.current?.closeUnused()
    if (op?.authorizationUrl && projectLoginActive(op) && popup.current && navigated.current !== op.id) {
      const opened = projectAuthorizationUrl(op.authorizationUrl) && popup.current.navigate(op.authorizationUrl)
      setBlocked(!opened)
      if (opened) navigated.current = op.id
      else popup.current.closeUnused()
    }
  }, [op, client, projectId])
  const start = async () => {
    if (!available || busy.current || active || (!account && !name.trim())) return
    busy.current = true; setStarting(true); setError(null); setLocal(null)
    popup.current?.closeUnused(); popup.current = reserveAuthorizationWindow(); navigated.current = null
    try {
      const next = await startProjectLogin(projectId, account ? { provider: provider.id, accountId: account.id, expectedRevision: account.revision } : { provider: provider.id, name: name.trim() })
      if (!mounted.current) { popup.current?.closeUnused(); return }
      currentId.current = next.operation.id; setLocal(next)
      void client.invalidateQueries({ queryKey: credentialKeys.operations(projectId) })
    } catch (e) {
      if (mounted.current) { setError(e); popup.current?.closeUnused(); void collection.refetch() }
    } finally { busy.current = false; if (mounted.current) setStarting(false) }
  }
  const apply = async (id: string, next: Schemas['ProjectModelAuthState']) => {
    await client.cancelQueries({ queryKey: [...credentialKeys.operations(projectId), id] })
    client.setQueryData([...credentialKeys.operations(projectId), id], next); setLocal(next)
  }
  const cancel = async () => {
    if (!available || !op || busy.current) return
    const id = op.id; busy.current = true; setCancelling(true); setError(null)
    try {
      const next = await cancelProjectLogin(projectId, id)
      if (mounted.current && currentId.current === id) {
        await apply(id, next)
        void collection.refetch()
      }
    } catch (e) { if (mounted.current && currentId.current === id) setError(e) }
    finally { busy.current = false; if (mounted.current) setCancelling(false) }
  }
  const view = starting ? 'opening' : error && !active ? 'failed' : op?.status === 'pending' ? 'opening' : op?.status === 'awaiting_authorization' ? 'waiting' : op?.status === 'succeeded' ? 'success' : op?.status
  const guidance = authorizationHref ? copy.openOrCancel : rejectedAuthorization ? copy.urlRejected : copy.preparing
  const feedbackDetail = op?.errorCode ? loginErrors[op.errorCode] : undefined
  return <div className="grid min-w-0 gap-3">
    {!account && <div className="grid gap-1.5">
      <Label htmlFor={`login-name-${projectId}-${provider.id}`}>{copy.nameLabel(displayName)}</Label>
      {/* Restoring an in-progress operation only displays its fixed name; it doesn't overwrite the user's local draft that hasn't been
          submitted yet. */}
      <Input id={`login-name-${projectId}-${provider.id}`} maxLength={200} value={active ? (op?.name ?? name) : name} disabled={starting || active} aria-describedby={active ? `login-name-hint-${projectId}-${provider.id}` : undefined} onChange={e => setName(e.target.value)} />
      {active && <p id={`login-name-hint-${projectId}-${provider.id}`} role="status" className="text-[13px] text-ink-700">{copy.nameLocked}{guidance}{copy.restartNote}</p>}
    </div>}
    <Button type="button" variant="secondary" className="justify-self-start" disabled={!available || starting || active || (!account && !name.trim()) || collection.isPending} onClick={() => void start()}>{account ? copy.relogin : t.credentials.providerPicker.login(displayName)}</Button>
    {op?.name && <p className="text-[13px] [overflow-wrap:anywhere]">{copy.newAccountLabel}{op.name}</p>}
    {view && <LoginFeedback view={view} detail={feedbackDetail} hasAccount={!!account && account.status !== 'deleted'} blocked={blocked && !!authorizationHref} cancelling={cancelling} onCancel={active ? () => void cancel() : undefined} onRetry={!active ? () => void start() : undefined} authorizationHref={authorizationHref} onOpen={authorizationHref ? () => {
      // The URL is known: the native link navigates synchronously, so close the reserved window that hasn't navigated yet, to avoid
      // interference from stale WindowProxy/HMR references.
      popup.current?.closeUnused(); popup.current = null; navigated.current = op!.id; setBlocked(false)
    } : undefined} />}
    {rejectedAuthorization && <div role="alert" className="grid gap-2 text-[13px]"><p>{copy.urlRejectedNoOpen}</p><Button type="button" size="sm" variant="secondary" onClick={() => void detail.refetch()}>{copy.reread}</Button></div>}
    <ErrorAlert error={error ?? detail.error ?? collection.error} />
  </div>
}
