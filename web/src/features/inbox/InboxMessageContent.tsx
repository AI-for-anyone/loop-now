import type { Schemas } from '@/api/client'
import { Markdown } from '@/features/chat/Markdown'
import { useInboxMessageReplyFolder } from '@/features/chat/use-reply-folder'
import { MessageImages } from '@/features/images/MessageImages'
import { InboxNotice } from './InboxNotice'
import { QuestionSummary } from './Question'
import type { InboxOwner } from './ReadonlyMessage'

// The whole of an opened Inbox message: its text as Markdown (local file links resolved in the reply folder), its images, a
// question's summary and a platform notice. Shared by the read-only inboxes and the chat's platform stamp, so a message reads the
// same in both.
export function InboxMessageContent({ message, owner }: { message: Schemas['InboxMessage']; owner: InboxOwner }) {
  const folder = useInboxMessageReplyFolder(message, owner)
  return (
    <>
      <Markdown text={message.text} folder={folder} />
      <MessageImages images={message.images} />
      {message.question && <QuestionSummary question={message.question} />}
      {message.notice && <InboxNotice notice={message.notice} />}
    </>
  )
}
