import { useSyncExternalStore } from 'react'
import { CopyIcon, ExternalLinkIcon, FolderOpenIcon, KeyRoundIcon, LoaderCircleIcon, OctagonXIcon, Undo2Icon, XIcon } from 'lucide-react'
import type { Schemas } from '@/api/client'
import { serverVersionStore } from '@/api/client'
import {
  useBrowser,
  useCloseBrowserTab,
  useCreateBrowserPairingCode,
  useRevealBrowserExtensionFolder,
  useRevokeBrowserSiteGrant,
  useStopBrowser,
  useTakeBackBrowserTab,
} from '@/api/browser'
import { useServerPathPicker } from '@/api/path-picker'
import { useContextInfo } from '@/api/queries'
import { ErrorAlert } from '@/components/ErrorAlert'
import { RuntimeBadge } from '@/components/RuntimeBadge'
import { PageBody } from '@/components/Sheet'
import { SheetSection } from '@/components/SheetSections'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { t } from '@/i18n'
import { useCopiedFlag } from '@/lib/use-copied-flag'

const copy = t.browser

// Copies a value and says "Copied" for a moment; when the browser refuses the clipboard, the value stays there to select by hand.
function CopyValue({ value, label }: { value: string; label?: string }) {
  const [copied, flash] = useCopiedFlag()
  return (
    <Button
      type="button"
      size="xs"
      variant="secondary"
      aria-label={label ? `${t.common.copy}: ${label}` : undefined}
      onClick={() => {
        navigator.clipboard.writeText(value).then(flash, () => undefined)
      }}
    >
      <CopyIcon aria-hidden="true" />
      {copied ? t.common.copied : t.common.copy}
    </Button>
  )
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-ink-700">{label}</dt>
      <dd className="min-w-0 [overflow-wrap:anywhere]">{children}</dd>
    </>
  )
}

// A store install updates itself; only the development copy (or an older extension, which says nothing) can lag behind the one this
// Loop Now comes with.
const fromFolder = (ext: Schemas['BrowserExtension']) => ext.source === null || ext.source === 'folder'
const outdated = (ext: Schemas['BrowserExtension']) =>
  ext.connected && fromFolder(ext) && ext.version !== null && ext.bundledVersion !== null && ext.version !== ext.bundledVersion

const connectedVia = (ext: Schemas['BrowserExtension']) =>
  ext.source === 'folder' ? copy.extension.viaFolder : ext.source === 'pairing' ? copy.extension.viaPairing : ext.source === 'nativeHost' ? copy.extension.viaNativeHost : copy.extension.local

// Connected, an older copy that needs a reload, or not connected: shown next to the section's title.
function ExtensionBadge({ ext }: { ext: Schemas['BrowserExtension'] }) {
  const old = outdated(ext)
  return (
    <Badge tone={!ext.connected ? 'danger' : old ? 'warning' : 'success'} data-extension-state={!ext.connected ? 'not-connected' : old ? 'outdated' : 'connected'}>
      {!ext.connected ? copy.extension.notConnected : old ? copy.extension.outdated : copy.extension.connected}
    </Badge>
  )
}

function ExtensionCard({ state }: { state: Schemas['BrowserState'] }) {
  const server = useSyncExternalStore(serverVersionStore.subscribe, serverVersionStore.get)
  const ext = state.extension
  return (
    <div className="flex flex-col gap-3">
      <dl className="grid grid-cols-[minmax(80px,110px)_minmax(0,1fr)] gap-x-4 gap-y-2 text-[13.5px]">
        <Row label={copy.extension.version}>
          {ext.connected && ext.version && !fromFolder(ext) ? (
            <span className="font-mono text-[13px]">{ext.version}</span>
          ) : ext.version ?? ext.bundledVersion ? (
            <span className="font-mono text-[13px]">{copy.extension.versionValue(ext.version ?? ext.bundledVersion ?? '', server ?? copy.extension.unknown)}</span>
          ) : (
            copy.extension.unknown
          )}
        </Row>
        <Row label={copy.extension.connection}>{connectedVia(ext)}</Row>
        <Row label={copy.extension.chrome}>{ext.chrome ? copy.extension.chromeValue(ext.chrome) : copy.extension.unknown}</Row>
      </dl>
      {!ext.connected && <p className="text-[13px] text-ink-700">{copy.extension.notConnectedHint}</p>}
      {outdated(ext) && <p className="text-[13px] font-semibold text-pink-text">{copy.extension.outdatedHint(ext.version ?? '', ext.bundledVersion ?? '')}</p>}
    </div>
  )
}

// The one-time code the extension's popup asks for when it cannot find this Loop Now by itself; made only at this computer's own door.
function PairingCode() {
  const door = useContextInfo().data?.door
  const make = useCreateBrowserPairingCode()
  const code = make.data
  if (door !== undefined && door !== 'local') return <p className="text-[13px] text-ink-700">{copy.install.codeRemote}</p>
  return (
    <div className="flex flex-col gap-2.5" data-pairing>
      <p className="text-[13px] text-ink-700">{copy.install.codeHint}</p>
      <div>
        <Button type="button" size="sm" variant={code ? 'secondary' : 'default'} disabled={make.isPending} onClick={() => make.mutate()}>
          {make.isPending ? <LoaderCircleIcon aria-hidden="true" className="riso-spin motion-reduce:animate-none" /> : <KeyRoundIcon aria-hidden="true" />}
          {code ? copy.install.newCode : copy.install.getCode}
        </Button>
      </div>
      {code && (
        <dl className="grid grid-cols-[minmax(64px,90px)_minmax(0,1fr)] items-center gap-x-4 gap-y-2 text-[13.5px]">
          <dt className="text-ink-700">{copy.install.address}</dt>
          <dd className="flex min-w-0 flex-wrap items-center gap-2">
            <code className="rounded-sm border border-hairline bg-surface-subtle px-1.5 py-0.5 font-mono text-[12.5px] break-all" data-pairing-server>
              {code.server}
            </code>
            <CopyValue value={code.server} label={copy.install.address} />
          </dd>
          <dt className="text-ink-700">{copy.install.code}</dt>
          <dd className="flex min-w-0 flex-wrap items-center gap-2">
            <code className="rounded-sm border-[1.5px] border-ink bg-surface-control px-2.5 py-1 font-mono text-[18px] font-semibold tracking-[0.12em]" data-pairing-code>
              {code.code}
            </code>
            <CopyValue value={code.code} label={copy.install.code} />
          </dd>
          <dd className="col-start-2 text-[12.5px] text-ink-700">{copy.install.expires(t.common.time(code.expiresAt))}</dd>
        </dl>
      )}
      <ErrorAlert error={make.error} />
    </div>
  )
}

// Install: from the Chrome Web Store (when it is listed), then connected by Loop Now's native messaging helper or a pairing code; loading
// the development copy is kept under "For development".
function Install({ state }: { state: Schemas['BrowserState'] }) {
  const host = state.nativeHost
  return (
    <div className="flex flex-col gap-4">
      <ol className="flex list-decimal flex-col gap-3 pl-5 text-[13.5px] marker:text-ink-700">
        <li>
          {state.storeUrl ? (
            <span className="flex flex-col items-start gap-2">
              {copy.install.storeStep}
              <Button asChild size="sm">
                <a href={state.storeUrl} target="_blank" rel="noopener noreferrer" data-store-link>
                  <ExternalLinkIcon aria-hidden="true" />
                  {copy.install.storeButton}
                </a>
              </Button>
            </span>
          ) : (
            <span className="text-ink-700">{copy.install.storeSoon}</span>
          )}
        </li>
        <li>
          <span className="flex flex-col gap-2">
            {copy.install.connectStep}
            <span className="text-ink-700" data-native-host={host.installed ? 'installed' : 'missing'}>
              {host.installed ? copy.install.nativeHost(host.browsers.join(', ') || 'Chrome') : copy.install.noNativeHost}
            </span>
          </span>
        </li>
      </ol>
      <div className="flex flex-col gap-2 rounded-ticket border border-hairline-strong px-3.5 py-3">
        <h3 className="text-[13.5px] font-semibold">{copy.install.codeTitle}</h3>
        {host.installed && <p className="text-[13px] text-ink-700">{copy.install.codeFallback}</p>}
        <PairingCode />
      </div>
      <p className="text-[12.5px] text-ink-700">{copy.install.after}</p>
      {state.folder && (
        <details className="group rounded-ticket border border-dashed border-hairline-strong px-3.5 py-2.5" data-development>
          <summary className="cursor-pointer text-[13.5px] font-semibold select-none">{copy.install.devTitle}</summary>
          <div className="mt-2.5 flex flex-col gap-2.5">
            <p className="text-[13px] text-ink-700">{copy.install.devHint}</p>
            <InstallSteps folder={state.folder} />
          </div>
        </details>
      )}
    </div>
  )
}

function InstallSteps({ folder }: { folder: string }) {
  const canReveal = useServerPathPicker(true)
  const reveal = useRevealBrowserExtensionFolder()
  const mac = navigator.userAgent.includes('Mac')
  return (
    <div className="flex flex-col gap-3">
      <ol className="flex list-decimal flex-col gap-2.5 pl-5 text-[13.5px] marker:text-ink-700">
        <li>
          <span className="inline-flex flex-wrap items-center gap-2">
            {copy.install.step1}
            <code className="rounded-sm border border-hairline bg-surface-subtle px-1.5 py-0.5 font-mono text-[12.5px]">chrome://extensions</code>
            <CopyValue value="chrome://extensions" label="chrome://extensions" />
          </span>
        </li>
        <li>{copy.install.step2}</li>
        <li>
          <span className="flex flex-col gap-1.5">
            {copy.install.step3}
            <span className="flex min-w-0 flex-wrap items-center gap-2">
              <code className="min-w-0 rounded-sm border border-hairline bg-surface-subtle px-1.5 py-0.5 font-mono text-[12.5px] break-all" data-extension-folder>
                {folder}
              </code>
              <CopyValue value={folder} label={folder} />
              {canReveal && (
                <Button type="button" size="xs" variant="secondary" disabled={reveal.isPending} onClick={() => reveal.mutate()}>
                  <FolderOpenIcon aria-hidden="true" />
                  {mac ? copy.install.reveal : copy.install.revealOther}
                </Button>
              )}
            </span>
          </span>
        </li>
      </ol>
      <ErrorAlert error={reveal.error} />
    </div>
  )
}

function AgentsList({ agents }: { agents: Schemas['BrowserAgent'][] }) {
  return (
    <div className="flex flex-col gap-3">
      {agents.length === 0 ? (
        <p className="text-[13.5px] text-ink-700">{copy.agents.none}</p>
      ) : (
        <ul className="flex flex-wrap gap-2">
          {agents.map((agent) => (
            <li key={agent.agentId} className="inline-flex items-center gap-2 rounded-full border border-hairline-strong bg-surface-control py-1 pr-1.5 pl-3 text-[13.5px] font-medium">
              {agent.name}
              <RuntimeBadge runtime={agent.runtime} />
            </li>
          ))}
        </ul>
      )}
      <p className="rounded-ticket border border-hairline-strong bg-tint-yellow px-3.5 py-2.5 text-[13px] font-medium">{copy.agents.risk}</p>
    </div>
  )
}

const ownerName = (tab: Schemas['BrowserTab']) => (tab.taskNumber !== null ? copy.tabs.task(tab.agentName, tab.taskNumber) : tab.agentName)

type StopMutation = ReturnType<typeof useStopBrowser>

// The tabs of the Loop Now group: the ones an Agent opened are closed from here; one the person handed over is taken back instead (it
// stays open).
function TabsTable({ state, stop }: { state: Schemas['BrowserState']; stop: StopMutation }) {
  const close = useCloseBrowserTab()
  const takeBack = useTakeBackBrowserTab()
  return (
    <div className="flex flex-col gap-3">
      {!state.extension.connected && state.tabs.length > 0 && <p className="text-[13px] text-ink-700">{copy.tabs.lastKnown}</p>}
      {state.tabs.length === 0 ? (
        <p className="text-[13.5px] text-ink-700">{copy.tabs.none}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[440px] border-collapse text-left text-[13.5px]">
            <thead>
              <tr className="border-b border-hairline-strong text-[12px] tracking-[0.04em] text-ink-700 uppercase">
                <th scope="col" className="py-2 pr-3 font-semibold">
                  {copy.tabs.agent}
                </th>
                <th scope="col" className="py-2 pr-3 font-semibold">
                  {copy.tabs.page}
                </th>
                <th scope="col" className="py-2 pr-3 font-semibold">
                  {copy.tabs.openedAt}
                </th>
                <th scope="col" className="py-2 font-semibold">
                  <span className="sr-only">{copy.tabs.action}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {state.tabs.map((tab) => (
                <tr key={tab.tabId} className="border-b border-dashed border-hairline" data-browser-tab={tab.tabId}>
                  <td className="py-2 pr-3 align-top font-medium">
                    {ownerName(tab)}
                    {tab.handedOver && (
                      <Badge tone="info" className="ml-2 align-middle" data-handed-over>
                        {copy.tabs.handed}
                      </Badge>
                    )}
                  </td>
                  <td className="max-w-[320px] py-2 pr-3 align-top">
                    <span className="block truncate" title={tab.url}>
                      {tab.title || tab.url}
                    </span>
                  </td>
                  <td className="py-2 pr-3 align-top whitespace-nowrap text-ink-700">
                    <time dateTime={tab.openedAt}>{t.common.time(tab.openedAt)}</time>
                  </td>
                  <td className="py-1.5 text-right align-top">
                    {tab.handedOver ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={takeBack.isPending || !state.extension.connected}
                        aria-label={copy.tabs.takeBackTab(tab.title || tab.url)}
                        onClick={() => takeBack.mutate(tab.tabId)}
                      >
                        <Undo2Icon aria-hidden="true" />
                        {copy.tabs.takeBack}
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={close.isPending || !state.extension.connected}
                        aria-label={copy.tabs.closeTab(tab.title || tab.url)}
                        onClick={() => close.mutate(tab.tabId)}
                      >
                        <XIcon aria-hidden="true" />
                        {copy.tabs.close}
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-[12.5px] text-ink-700">{copy.tabs.stopHint}</p>
      <ErrorAlert error={close.error ?? takeBack.error ?? stop.error} />
    </div>
  )
}

// Always there: an action waiting for an approval has no tab yet, and stopping ends it too.
function StopAll({ stop }: { stop: StopMutation }) {
  return (
    <Button type="button" size="sm" variant="destructive" disabled={stop.isPending} onClick={() => stop.mutate()}>
      {stop.isPending ? <LoaderCircleIcon aria-hidden="true" className="riso-spin motion-reduce:animate-none" /> : <OctagonXIcon aria-hidden="true" />}
      {stop.isPending ? copy.tabs.stopping : copy.tabs.stopAll}
    </Button>
  )
}

function GrantsTable({ grants }: { grants: Schemas['BrowserSiteGrant'][] }) {
  const revoke = useRevokeBrowserSiteGrant()
  return (
    <div className="flex flex-col gap-3">
      {grants.length === 0 ? (
        <p className="text-[13.5px] text-ink-700">{copy.grants.none}</p>
      ) : (
        <ul className="flex flex-col border-t border-hairline-strong">
          {grants.map((grant) => (
            <li key={grant.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-dashed border-hairline py-2 text-[13.5px]" data-site-grant={grant.site}>
              <span className="font-medium">{grant.agentName}</span>
              <span className="font-mono text-[13px] [overflow-wrap:anywhere]">{grant.site}</span>
              <time className="text-ink-700" dateTime={grant.createdAt}>
                {t.common.time(grant.createdAt)}
              </time>
              <Button
                type="button"
                size="xs"
                variant="destructive-link"
                className="ml-auto"
                disabled={revoke.isPending}
                aria-label={copy.grants.revokeLabel(grant.agentName, grant.site)}
                onClick={() => revoke.mutate(grant.id)}
              >
                {copy.grants.revoke}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <p className="text-[12.5px] text-ink-700">{copy.grants.hint}</p>
      <ErrorAlert error={revoke.error} />
    </div>
  )
}

// Settings › Browser: whether Loop Now's Chrome extension is installed and connected, how to install it, which Agents may use Chrome, the
// Agent tabs open now (with "Stop all"), and the sites an Agent may act on without asking.
export function BrowserSettings() {
  const browser = useBrowser()
  const stop = useStopBrowser()
  const state = browser.data
  return (
    <PageBody width="narrow" innerClassName="flex flex-col gap-6 pb-12">
      <p className="text-[14px] text-ink-700">{copy.intro}</p>
      {browser.isError && <ErrorAlert error={browser.error} />}
      {state && (
        <>
          <SheetSection id="browser-extension" titleId="browser-extension-title" index={0} title={copy.extension.title} meta={<ExtensionBadge ext={state.extension} />}>
            <ExtensionCard state={state} />
          </SheetSection>
          <SheetSection id="browser-install" titleId="browser-install-title" index={1} title={copy.install.title}>
            <Install state={state} />
          </SheetSection>
          <SheetSection id="browser-agents" titleId="browser-agents-title" index={2} title={copy.agents.title(state.agents.length)}>
            <AgentsList agents={state.agents} />
          </SheetSection>
          <SheetSection id="browser-tabs" titleId="browser-tabs-title" index={3} title={copy.tabs.title(state.tabs.length)} actions={<StopAll stop={stop} />}>
            <TabsTable state={state} stop={stop} />
          </SheetSection>
          <SheetSection id="browser-grants" titleId="browser-grants-title" index={4} title={copy.grants.title(state.siteGrants.length)}>
            <GrantsTable grants={state.siteGrants} />
          </SheetSection>
        </>
      )}
    </PageBody>
  )
}
