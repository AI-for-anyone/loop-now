import { useInRouterContext, useSearchParams } from 'react-router'
import { githubLocatorKey } from './github-authorization'
import { larkLoginLocatorKey } from '@/lib/useOriginalActionLocator'
import { t } from '@/i18n'
import { ProjectLarkUserLogin } from './ProjectLarkUserLogin'
import { LarkAccountDetails } from './LarkAccountDetails'
import { LocalCLIImport } from './LocalCLIImport'
import { CLIConnectionVerification } from './CLIConnectionVerification'
import { useContext, createContext, useId, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { Schemas } from '@/api/client'
import { cliAuthActive, useProjectCLIAuth } from '@/api/cli-auth'
import { useVerificationState, verificationActive, verificationUnsupported } from '@/api/cli-verification'
import { createProjectAccount, deleteProjectAccount, invalidateProjectCredentials, projectCredentialsUnsupported, readProjectAccount, renameProjectAccount, replaceProjectAccount, useCredentialImpact, useProjectAccounts } from '@/api/project-credentials'
import { useCliTemplates } from '@/api/queries'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { ErrorAlert } from '@/components/ErrorAlert'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { Label } from '@/components/ui/label'
import { selectClass } from '@/lib/field'
import { CliToolStatus, WarningList } from '@/features/agent-config/CredentialStatus'
import { accountStatus, accountSummary } from './account-copy'
import { CredentialEditor, type CredentialInput } from './CredentialEditor'
import { GoogleLogin } from './GoogleLogin'
import { GitHubLogin } from './GitHubLogin'
import { ProjectCredentialsAvailable, useProjectCredentialsAvailable } from './project-availability'

const VERIFIABLE_CLIS = new Set(['gh', 'lark-cli', 'gcloud', 'psql', 'mysql'])

// One capability read covers the errors of the whole list; existing forms are kept while temporarily unavailable and are never switched to
// a different credential identity. The project keeps CLI accounts only (each runtime uses its own CLI's login for models).
// embedded: in project settings it sits inside the Credentials tab.
export function ProjectCredentialSettings({ projectId, embedded = false }: { projectId: string; embedded?: boolean }) {
  const accounts = useProjectAccounts(projectId)
  const available = !!accounts.data && !accounts.error
  return <ProjectCredentialsAvailable value={available}><AccountsLayout.Provider value={embedded}>
    {!available && <AccountCard title={t.credentials.accounts.title} merged={embedded}>
      {projectCredentialsUnsupported(accounts.error)
        ? <p role="alert" className="text-[13.5px] font-medium">{t.credentials.accounts.unsupported}</p>
        : accounts.error ? <ErrorAlert error={accounts.error} /> : <p role="status">{t.credentials.accounts.loading}</p>}
      <div className="flex flex-wrap gap-2"><Button disabled>{t.credentials.accounts.browserLogin}</Button><Button disabled>{t.credentials.accounts.addAccount}</Button>{accounts.error && <Button variant="secondary" disabled={accounts.isFetching} onClick={() => void accounts.refetch()}>{t.credentials.accounts.reload}</Button>}</div>
    </AccountCard>}
    {accounts.data && <fieldset disabled={!available} hidden={!available} className={available ? 'grid min-w-0 gap-4' : 'hidden'}>
      <ProjectAccounts projectId={projectId} />
    </fieldset>}
  </AccountsLayout.Provider></ProjectCredentialsAvailable>
}

// cli: only that CLI's accounts, and only it can be added.
type AccountsProps = { projectId: string; cli?: string }
export function ProjectAccounts(props: AccountsProps) {
  const routed = useInRouterContext()
  return routed ? <RoutedAccounts {...props} /> : <Accounts {...props} />
}
function RoutedAccounts(props: AccountsProps) {
  const [params] = useSearchParams()
  // Restore the owning UI before GET-only recovery; never infer an operation
  // from a secret or dispatch another POST during refresh.
  return <Accounts {...props} recoveryParams={params} initialSlot={props.cli ?? (params.has(githubLocatorKey(props.projectId)) ? 'gh' : [...params.keys()].some(key => key.startsWith(larkLoginLocatorKey(props.projectId).replace(/new$/, ''))) ? 'lark-cli' : '')} />
}
function Accounts({ projectId, cli, initialSlot = cli ?? '', recoveryParams }: AccountsProps & { initialSlot?: string; recoveryParams?: URLSearchParams }) {
  const accounts = useProjectAccounts(projectId), templates = useCliTemplates(), client = useQueryClient()
  const [slot, setSlot] = useState(initialSlot), [creating, setCreating] = useState(false)
  const [retained, setRetained] = useState<Record<string, Schemas['ProjectCredentialAccount']>>({})
  const id = useId()
  const template = templates.data?.templates.find(item => item.name === slot)
  const options = (templates.data?.templates ?? []).map(item => ({ value: item.name, label: item.name }))
  const live = accounts.data?.accounts.filter(account => !cli || account.cli === cli) ?? []
  // A remote delete must not unmount a secret form that is still being edited; keep the editing owner, and let the submit / a GET re-read
  // the safe tombstone.
  const list = [...live, ...Object.values(retained).filter(account => !live.some(item => item.id === account.id))]
  const saveNew = async (input: CredentialInput) => {
    await createProjectAccount(projectId, { purpose: 'cli', cli: slot, name: input.name.trim(), credential: { type: 'cli', fields: input.fields } })
    await invalidateProjectCredentials(client, projectId)
  }
  return <AccountCard title={t.credentials.accounts.cliTitle}>
    <p className="text-[13.5px]">{t.credentials.accounts.cliIntro}</p>
    <ErrorAlert error={accounts.error} />
    {!accounts.data && !accounts.isError && <p role="status">{t.credentials.accounts.loadingList}</p>}
    {accounts.data && list.length === 0 && <p className="text-[13.5px] text-ink-500">{t.credentials.accounts.empty}</p>}
    <ul className="grid min-w-0 gap-3">{list.map(account => {
      const hasRowRecovery = Boolean(
        recoveryParams &&
        ((account.cli === 'gh' && recoveryParams.has(githubLocatorKey(account.projectId, account.id))) ||
          (account.cli === 'lark-cli' && recoveryParams.has(larkLoginLocatorKey(account.projectId, account.id)))),
      )
      return <AccountRow key={account.id} account={account} missing={!live.some(item => item.id === account.id)} hasRecoveryLocator={hasRowRecovery} onEditing={editing => setRetained(previous => { const next = { ...previous }; if (editing) next[account.id] = account; else delete next[account.id]; return next })} template={templates.data?.templates.find(item => item.name === account.cli)} />
    })}</ul>
    {!cli && <LocalCLIImport projectId={projectId} />}
    <div className="grid min-w-0 gap-3 border-t border-hairline pt-4">
      <Label htmlFor={id}>{t.credentials.accounts.addCliLabel}</Label>
      <select id={id} className={selectClass} disabled={creating || !!cli} value={slot} onChange={e => setSlot(e.target.value)}><option value="">{t.credentials.accounts.choose}</option>{options.filter(option => !cli || option.value === cli).map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select>
      <ErrorAlert error={templates.error} />
      {template && <CliToolStatus template={template} />}
      {slot && <AccountImpact projectId={projectId} cli={slot} />}
      {slot === 'gcloud' && template && <GoogleLogin key={`${projectId}:gcloud:new`} projectId={projectId} />}
      {slot === 'lark-cli' && template && <ProjectLarkUserLogin projectId={projectId} applicationSetup={<Button type="button" variant="secondary" disabled={creating} onClick={() => setCreating(true)}>{t.credentials.lark.prepareApplication}</Button>} />}
      {slot === 'gh' && template && <><p className="text-[13px]">{t.credentials.github.purpose}</p><GitHubLogin projectId={projectId} /><p className="text-[13px]">{t.credentials.github.patDescription}</p><a className="text-[13px] font-medium text-ink underline" href="https://cli.github.com/manual/gh_auth_login" target="_blank" rel="noopener noreferrer">{t.credentials.github.patHelp}</a></>}
      {!creating && !!template && <Button type="button" variant="secondary" className="justify-self-start" onClick={() => setCreating(true)}>{slot === 'gcloud' ? t.credentials.accounts.enterServiceAccount : slot === 'gh' ? t.credentials.github.pat : slot === 'lark-cli' ? t.credentials.lark.botCreate : t.credentials.accounts.enterTemplate}</Button>}
      {creating && <CredentialEditor key={slot} id={`new:${projectId}:cli:${slot}`} mode="create-cli" template={template} revision={0} summary={t.credentials.accounts.newAccount} readLatest={async () => ({ revision: 0, summary: t.credentials.accounts.newUnknown })} onSave={saveNew} onClose={() => setCreating(false)} />}
    </div>
  </AccountCard>
}

export function AccountImpact({ projectId, cli, accountId }: { projectId: string; cli: string; accountId?: string }) {
  const available = useProjectCredentialsAvailable()
  const impact = useCredentialImpact(projectId, cli, accountId, available)
  return <div className="grid min-w-0 gap-2 rounded-input border border-hairline bg-surface-subtle p-3 text-[13px]">
    <p className="font-semibold">{t.credentials.accounts.impactTitle}</p>
    <ErrorAlert error={impact.error} />
    {!impact.data && !impact.isError && <p>{t.credentials.accounts.impactLoading}</p>}
    {impact.data && <><p>{impact.data.agents.length ? impact.data.agents.map(agent => t.credentials.accounts.impactAgent(agent.name, agent.mode === 'connection_set' ? t.credentials.accounts.modeConnectionSet : agent.mode === 'explicit' ? t.credentials.accounts.modeExplicit : agent.mode === 'automatic' ? t.credentials.accounts.modeAutomatic : t.credentials.accounts.modeUnknown)).join(t.credentials.accounts.listSeparator) : t.credentials.accounts.noUsers}{t.credentials.accounts.revisionPrefix}{impact.data.credentialsRevision}</p><p>{accountId ? t.credentials.accounts.replaceImpact : t.credentials.accounts.addImpact}</p></>}
    <p>{t.credentials.accounts.capturedNote}</p>
  </div>
}

function AccountRow({ account, template, missing, hasRecoveryLocator, onEditing }: { account: Schemas['ProjectCredentialAccount']; template?: Schemas['CliTemplate']; missing: boolean; hasRecoveryLocator: boolean; onEditing: (editing: boolean) => void }) {
  const client = useQueryClient()
  const available = useProjectCredentialsAvailable()
  const [editing, setEditing] = useState<'rename' | 'replace' | null>(null), [deleteRevision, setDeleteRevision] = useState<number | null>(null)
  const [verifyOpen, setVerifyOpen] = useState(false), [reloginOpen, setReloginOpen] = useState(false)
  const slot = account.cli ?? ''

  const canVerify = !missing && account.purpose === 'cli' && !!account.cli && VERIFIABLE_CLIS.has(account.cli) && !!account.currentVersionId && account.status !== 'deleted'
  const reloginKind =
    !missing && account.purpose === 'cli' && account.cli === 'gcloud'
        ? 'gcloud'
        : !missing && account.purpose === 'cli' && account.cli === 'gh'
          ? 'gh'
          : !missing && account.cli === 'lark-cli' && account.authMethod === 'oauth'
            ? 'lark'
            : null

  // Progressive disclosure: keep heavy verification and re-login sub-panels collapsed unless the user expands them, or an active operation,
  // error, or URL recovery locator targets this row.
  const verificationState = useVerificationState(account.projectId, account.id, account.currentVersionId ?? '', available && canVerify)
  const verificationOp = verificationState.data?.operation
  const verifyAutoOpen =
    canVerify &&
    ((!!verificationOp && (verificationActive(verificationOp) || verificationOp.status === 'failed')) ||
      (verificationState.isError && !verificationUnsupported(verificationState.error)))

  const cliAuthFilter = reloginKind === 'gh' ? 'gh' : reloginKind === 'lark' ? 'lark-cli' : undefined
  const cliLogins = useProjectCLIAuth(account.projectId, available && (reloginKind === 'gcloud' || reloginKind === 'gh' || reloginKind === 'lark'), cliAuthFilter)
  const activeCliLogin =
    (reloginKind === 'gcloud' || reloginKind === 'gh' || reloginKind === 'lark') &&
    Boolean(cliLogins.data?.operations.some(op => op.projectId === account.projectId && op.cli === account.cli && op.targetAccountId === account.id && cliAuthActive(op)))

  const reloginAutoOpen = reloginKind !== null && (hasRecoveryLocator || activeCliLogin)
  const showVerify = canVerify && (verifyOpen || verifyAutoOpen)
  const showRelogin = reloginKind !== null && (reloginOpen || reloginAutoOpen)

  const save = async (input: CredentialInput, revision: number) => {
    if (editing === 'rename') await renameProjectAccount(account.projectId, account.id, input.name.trim(), revision)
    else await replaceProjectAccount(account.projectId, account.id, { type: 'cli', fields: input.fields }, revision)
    await invalidateProjectCredentials(client, account.projectId)
  }
  return <li className="grid min-w-0 gap-3 rounded-card border border-hairline bg-surface-control p-4">
    {missing && <p role="status" className="text-[13px] font-medium text-red-text">{t.credentials.accounts.missingFromList}</p>}
    <div className="flex min-w-0 flex-wrap items-center gap-2"><h3 className="min-w-0 flex-[1_1_160px] font-semibold [overflow-wrap:anywhere]">{account.name}</h3><Badge tone={account.status === 'saved' || account.status === 'logged_in' ? 'success' : 'danger'}>{accountStatus[account.status]}</Badge></div>
    <p className="text-[13px] [overflow-wrap:anywhere]">{slot} · {account.authMethod === 'oauth' ? account.cli === 'gcloud' ? t.credentials.accounts.methodGoogleBrowser : t.credentials.accounts.methodBrowser : account.cli === 'gcloud' ? t.credentials.accounts.methodServiceAccount : t.credentials.accounts.methodTemplate}{account.accountLabel ? ` · ${account.accountLabel}` : ''}{t.credentials.accounts.updatedPrefix}<time dateTime={account.updatedAt}>{t.chat.time(account.updatedAt)}</time></p>
    {account.cli === 'gh' && <GitHubIdentity account={account} />}
    {account.cli === 'lark-cli' && <LarkAccountDetails account={account} showName={false} />}
    {template && (account.cli === 'lark-cli' && account.authMethod === 'oauth' ? <p className="text-[13px]">{t.credentials.lark.executionSeparate}</p> : <CliToolStatus template={template} />)}
    {account.template && <><p className="text-[13px] [overflow-wrap:anywhere]">{template ? t.credentials.accounts.templateVersion(template.version) : t.credentials.accounts.templateUnavailable}{t.credentials.accounts.sourcePrefix}{account.template.source}{t.credentials.accounts.formatPrefix}{account.template.credentialFormat}{t.credentials.accounts.templateStatusPrefix}{t.credentials.accounts.templateStatuses[account.template.status] ?? account.template.status}{t.credentials.accounts.fieldsPrefix}{account.template.fieldNames.join(t.credentials.accounts.fieldSeparator)}</p><WarningList warnings={account.template.warnings} /></>}
    <div className="flex flex-wrap gap-2">
      <Button type="button" size="sm" variant="ghost" disabled={!!editing || missing} onClick={() => { onEditing(true); setEditing('rename') }}>{t.credentials.accounts.rename}</Button>
      {!!template && <Button type="button" size="sm" variant="secondary" disabled={!!editing || missing} onClick={() => { onEditing(true); setEditing('replace') }}>{t.credentials.accounts.replace}</Button>}
      {canVerify && <Button type="button" size="sm" variant="ghost" aria-expanded={showVerify} disabled={missing} onClick={() => setVerifyOpen(open => !open)}>{showVerify ? t.projects.settings.accounts.hideVerify : t.projects.settings.accounts.verify}</Button>}
      {reloginKind !== null && <Button type="button" size="sm" variant="ghost" aria-expanded={showRelogin} disabled={missing} onClick={() => setReloginOpen(open => !open)}>{showRelogin ? t.projects.settings.accounts.hideRelogin : t.projects.settings.accounts.relogin}</Button>}
      <Button type="button" size="sm" variant="ghost" disabled={missing} onClick={() => setDeleteRevision(account.revision)}>{t.credentials.accounts.delete}</Button>
    </div>
    {showVerify && <CLIConnectionVerification account={account} />}
    {showRelogin && reloginKind === 'gcloud' && <GoogleLogin key={`${account.projectId}:${account.id}`} projectId={account.projectId} account={account} />}
    {showRelogin && reloginKind === 'gh' && <GitHubLogin projectId={account.projectId} account={account} />}
    {showRelogin && reloginKind === 'lark' && <ProjectLarkUserLogin projectId={account.projectId} account={account} />}
    {editing && <AccountImpact projectId={account.projectId} cli={slot} accountId={account.id} />}
    {editing === 'replace' && account.cli === 'gh' && <p className="text-[13px]">{t.credentials.github.patReplace}</p>}
    {editing === 'replace' && account.cli === 'lark-cli' && account.authMethod === 'oauth' && <p className="text-[13px]">{t.credentials.lark.staticReplace}</p>}
    {editing && <CredentialEditor key={editing} id={`account:${account.id}:${editing}`} name={account.name} mode={editing === 'rename' ? 'rename' : 'replace-cli'} template={template} revision={account.revision} summary={accountSummary(account)} readLatest={async () => { const latest = await readProjectAccount(account.projectId, account.id); return { revision: latest.revision, summary: accountSummary(latest), deleted: latest.status === 'deleted' } }} onSave={save} onClose={() => { setEditing(null); onEditing(false) }} />}
    <ConfirmDialog open={available && deleteRevision !== null} onOpenChange={open => { if (!open) setDeleteRevision(null) }} title={t.credentials.accounts.deleteTitle(account.name)} body={t.credentials.accounts.deleteBody(deleteRevision ?? account.revision)} confirmLabel={t.credentials.accounts.deleteConfirm} destructive onConfirm={async () => { await deleteProjectAccount(account.projectId, account.id, deleteRevision!); await invalidateProjectCredentials(client, account.projectId) }}>
      {deleteRevision !== null && <AccountImpact projectId={account.projectId} cli={slot} accountId={account.id} />}
    </ConfirmDialog>
  </li>
}

function GitHubIdentity({ account }: { account: Schemas['ProjectCredentialAccount'] }) {
  const identity = account.githubIdentity
  if (!identity) return <p className="text-[13px]">{t.credentials.github.identityMissing}</p>
  return <dl className="grid min-w-0 gap-2 text-[13px] [overflow-wrap:anywhere]">
    <div><dt className="font-bold">{t.credentials.github.identity}</dt><dd>@{identity.login}</dd></div>
    <div><dt className="font-bold">{t.credentials.github.identityId}</dt><dd>{identity.userId}</dd></div>
    <div><dt className="font-bold">{t.credentials.github.granted}</dt><dd>{identity.grantedScopes === null ? t.credentials.github.unknownScopes : identity.grantedScopes.length ? identity.grantedScopes.join(' · ') : t.credentials.github.emptyScopes}</dd></div>
    <div><dt className="font-bold">{t.credentials.github.verifiedAt}</dt><dd>{identity.verifiedAt}</dd></div>
    <div>{t.credentials.github.permission}</div>
  </dl>
}

// When embedded in project settings: not a card but a flat block inside the Credentials tab;
// merged: the content merges straight into the container (used for unavailable/loading states).
const AccountsLayout = createContext(false)
function AccountCard({ title, children, merged = false }: { title: string; children: ReactNode; merged?: boolean }) {
  const id = useId()
  const embedded = useContext(AccountsLayout)
  if (merged) return <div className="grid min-w-0 gap-4">{children}</div>
  if (embedded) return <section aria-labelledby={id} className="grid min-w-0 gap-3.5 text-ink"><h3 id={id} className="text-[17px] leading-[1.3] font-semibold">{title}</h3>{children}</section>
  return <section aria-labelledby={id} className="grid min-w-0 gap-4 rounded-panel border border-hairline bg-surface-elevated px-6 py-[22px] text-ink shadow-surface"><h2 id={id} className="font-display-cn text-[24px] leading-[1.2] font-semibold">{title}</h2>{children}</section>
}
