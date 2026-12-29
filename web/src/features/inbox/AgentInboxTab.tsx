import { useEffect, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { ErrorAlert } from '@/components/ErrorAlert'
import { PageBody } from '@/components/Sheet'
import { useAgentInbox } from '@/api/inbox'
import { useAgentContext } from '@/features/agents/agent-context'
import { usePageAddress } from '@/features/file-panel/page-address'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { InboxLiveStatus } from './party'
import { ReadonlyMessage } from './ReadonlyMessage'

// The Agent's Inbox beside its conversation: a read-only view of the messages it received, newest first, with counts embedded
// directly inside the filter pills so they remain visible at every viewport width.
// Read state changes live with the inbox event stream; the console never marks messages read or unread on the Agent's behalf.
// ?message=<id> (the chat's "View message") opens that message; older pages load until it is found, at most a few. Each such link starts
// the page anew, also while it is open: with all messages, only that one unfolded.
export function AgentInboxTab() {
  const { search, visit } = usePageAddress()
  const target = search.get('message')
  return <AgentInbox key={target === null ? '' : visit} target={target} />
}

function AgentInbox({ target }: { target: string | null }) {
  const { agent } = useAgentContext()
  const [unreadOnly, setUnreadOnly] = useState(false)
  const all = useAgentInbox(agent.id, false)
  const inbox = useAgentInbox(agent.id, unreadOnly)
  const messages = inbox.data?.pages.flatMap((page) => page.messages) ?? []
  const found = target !== null && messages.some((message) => message.id === target)
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = all
  const loadedPages = all.data?.pages.length ?? 0
  useEffect(() => {
    if (target !== null && !found && !unreadOnly && hasNextPage && !isFetchingNextPage && loadedPages < maxLocatePages) void fetchNextPage()
  }, [target, found, unreadOnly, hasNextPage, isFetchingNextPage, loadedPages, fetchNextPage])
  const allMessages = all.data?.pages.flatMap((page) => page.messages) ?? []
  const more = all.hasNextPage ? '+' : ''
  const unreadCount = allMessages.filter((message) => message.readAt === null && message.cancelledAt === null).length

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      <PageBody width="wide" innerClassName="flex flex-col gap-3.5">
        {/* Top bar: filter pills with embedded counts, compact Read-only badge with tooltip, and live status. */}
        <div data-inbox-bar className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 border-b border-hairline pb-3">
          <ToggleGroup aria-label={t.agentInbox.filter} className="gap-2 bg-transparent p-0" value={unreadOnly ? 'unread' : 'all'} onValueChange={(value) => setUnreadOnly(value === 'unread')}>
            <ToggleGroupItem className={pillClass} value="all">
              <span>{t.agentInbox.all}</span>
              {all.isSuccess && (
                <span data-count="all" className="ml-1.5 font-mono text-[11.5px] font-medium text-ink-500 tabular-nums">
                  {`${allMessages.length}${more}`}
                </span>
              )}
            </ToggleGroupItem>
            <ToggleGroupItem className={pillClass} value="unread">
              <span>{t.agentInbox.unreadOnly}</span>
              {all.isSuccess && (
                <span
                  data-count="unread"
                  className={cn(
                    'ml-1.5 font-mono text-[11.5px] font-medium tabular-nums',
                    unreadCount > 0 ? 'text-pink-text' : 'text-ink-500',
                  )}
                >
                  {`${unreadCount}${more}`}
                </span>
              )}
            </ToggleGroupItem>
          </ToggleGroup>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[12px] text-ink-500">
            <Badge variant="chip" tone="neutral" title={t.agentInbox.readonly} aria-label={t.agentInbox.readonly}>
              {t.agentInbox.readonlyBadge}
            </Badge>
            <InboxLiveStatus className="text-[12px] font-semibold" />
          </div>
        </div>
        {inbox.isPending && <p className="text-[14px] text-ink-500">{t.common.loading}</p>}
        {inbox.isError && <ErrorAlert error={inbox.error} />}
        {inbox.isSuccess && messages.length === 0 && (
          <p className="p-6 text-center text-[14px] text-ink-500">{unreadOnly ? t.agentInbox.emptyUnread : t.agentInbox.empty}</p>
        )}
        {messages.length > 0 && (
          <ul aria-label={t.agentInbox.list(agent.name)} className="flex flex-col">
            {messages.map((message) => (
              <ReadonlyMessage key={message.id} layout="row" owner={{ kind: 'agent', agentId: agent.id }} message={message} located={message.id === target} />
            ))}
          </ul>
        )}
        {inbox.hasNextPage && (
          <Button variant="secondary" className="self-center" disabled={inbox.isFetchingNextPage} onClick={() => void inbox.fetchNextPage()}>
            {t.inbox.loadMore}
          </Button>
        )}
      </PageBody>
    </div>
  )
}

// How many pages the tab reads, at most, looking for the message a link opened.
const maxLocatePages = 10

const pillClass =
  'h-[34px] min-h-0 border border-transparent px-3.5 font-medium text-ink-700 hover:bg-surface-hover data-[state=on]:border-hairline-strong data-[state=on]:bg-surface-active data-[state=on]:font-semibold data-[state=on]:text-ink'
