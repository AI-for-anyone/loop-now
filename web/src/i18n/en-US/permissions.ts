// Permission modes (as T3): how often an Agent on a CLI asks before it acts, and the requests it sends to be approved.
export const permissions = {
  title: 'Permissions',
  modes: {
    supervised: { name: 'Supervised', hint: 'Asks before running commands and changing files' },
    accept_edits: { name: 'Auto-accept edits', hint: 'Changes files without asking; other actions still ask' },
    auto: { name: 'Auto', hint: "The CLI's own review approves routine actions and asks about the rest" },
    full: { name: 'Full access', hint: 'Runs commands and changes files without asking (as before)' },
  },
  // Auto on a runtime that has no review of its own, keyed by runtime id: Pi runs by Loop Now's rules and a short check by its own model.
  autoByRuntime: {
    pi: "Loop Now's rules let reading and edits in the working folder through and always ask about risky actions; anything else is first checked by the Agent's own model, one small extra model call",
  } as Record<string, string>,
  // With the person's own configuration on, keyed by runtime id: what the approvals do not cover.
  ownConfigByRuntime: {
    pi: 'Your own Pi configuration is on: the Pi extensions you installed also run, and these approvals do not bind them',
  } as Record<string, string>,
  current: (mode: string) => `Permissions: ${mode}`,
  fallback: (runtime: string, mode: string) => `${runtime} has no “${mode}”; it runs as Supervised`,
  onlyFull: (runtime: string) => `${runtime} never asks for approval; it runs with full access only`,
  ownRules: (runtime: string) => `${runtime} decides by its own permission rules what to ask about, so some commands run without asking; to be asked about each one, use Claude Code or Codex`,
  newAgentOnlyFull: (runtime: string) => `${runtime} doesn't ask for approval; this Agent will run with full access`,
  nextMessage: 'Applies from the next message',
  saving: 'Saving…',
  saved: 'Saved',
  defaultTitle: 'Permissions for new Agents',
  defaultHint: 'Applies to Agents created or imported from now on; change an existing Agent on its config page.',
  pickerTitle: 'Permissions',
  request: {
    label: 'Waiting for your approval',
    asks: (agent: string, kind: string) => `${agent} wants to ${kind}`,
    kinds: { command: 'run a command', file_change: 'change a file', tool: 'use a tool', network: 'reach the network', other: 'do something' },
    approve: 'Approve',
    reject: 'Reject',
    approving: 'Approving…',
    rejecting: 'Rejecting…',
    reasonLabel: 'Reason to reject',
    // Only runtimes that pass the reason on to the Agent say it is told (the server stores it either way).
    reasonPlaceholder: 'A typed reason rejects the request',
    reasonTold: { 'claude-code': 'A reason rejects the request and tells the Agent why', pi: 'A reason rejects the request and tells the Agent why' } as Record<string, string>,
    reasonNotTold: (runtime: string) => `${runtime} isn't told the reason; it is kept with the request here`,
    rejectWithReason: 'Reject with reason',
    waiting: (count: number) => `${count} ${count === 1 ? 'request is' : 'requests are'} waiting for your approval; the reply waits here`,
    alsoInInbox: 'The same question is in the Inbox; answer it in either place',
    answeredElsewhere: (outcome: string) => `Answered elsewhere: ${outcome}`,
    states: { pending: 'Waiting', approved: 'Approved', rejected: 'Rejected', cancelled: 'Cancelled' },
    reason: (text: string) => `Reason: ${text}`,
    stopRejects: 'Stopping the reply rejects every request still waiting',
    show: 'Show me',
    cancelReasons: { reply_stopped: 'the reply was stopped', reply_ended: 'the reply ended', process_exited: 'the CLI exited' } as Record<string, string>,
    // A browser action (Loop Now's browser tools): what it does, where, and "Allow on this site".
    browser: {
      badge: 'Chrome',
      asks: {
        open: (agent: string, target: string) => `${agent} wants to open ${target}`,
        navigate: (agent: string, target: string) => `${agent} wants to go to ${target}`,
        click: (agent: string, target: string) => `${agent} wants to click “${target}”`,
        type: (agent: string, target: string) => `${agent} wants to type into “${target}”`,
        press_key: (agent: string, target: string) => `${agent} wants to press ${target}`,
        close: (agent: string, target: string) => `${agent} wants to close “${target}”`,
      } as Record<string, (agent: string, target: string) => string>,
      asksPlain: {
        open: (agent: string) => `${agent} wants to open a page`,
        navigate: (agent: string) => `${agent} wants to go to another page`,
        click: (agent: string) => `${agent} wants to click on a page`,
        type: (agent: string) => `${agent} wants to type on a page`,
        press_key: (agent: string) => `${agent} wants to press a key on a page`,
        close: (agent: string) => `${agent} wants to close a tab`,
      } as Record<string, (agent: string) => string>,
      site: (site: string) => `Site: ${site}`,
      approve: 'Allow',
      approving: 'Allowing…',
      approveSite: 'Allow on this site',
      approvingSite: 'Allowing on the site…',
      approveSiteHint: (site: string) => `Clicks, typing and keys on ${site} won't be asked about again; revoke it in Settings › Browser`,
    },
  },
  inbox: {
    title: (agent: string) => `${agent} asks for approval`,
    open: 'See it in the chat',
    badge: 'Asks for approval: answering approves or rejects; a typed reason rejects it',
    // The request was cancelled (the reply was stopped or ended, or the CLI exited), so the question closed unanswered.
    cancelled: 'Cancelled: the reply ended before it was answered',
  },
  desktop: {
    title: (agent: string) => `${agent} asks for approval`,
  },
} as const
