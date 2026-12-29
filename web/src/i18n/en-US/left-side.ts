import type { Messages } from '..'
import { formatClock, formatDayClock, formatMonthDay } from './format'

const minute = 60_000
const hour = 60 * minute
const day = 24 * hour
const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

// The left side of the console: what waits for the person, projects with their running tasks and Agents, each with one line on
// what it does, and the cards that answer on the spot.
export const leftSide: Messages['leftSide'] = {
  since: (ms) => (ms < minute ? 'now' : ms < hour ? `${Math.floor(ms / minute)}m` : ms < day ? `${Math.floor(ms / hour)}h` : `${Math.floor(ms / day)}d`),
  when: (at, now) => {
    const ms = now - Date.parse(at)
    if (ms < minute) return 'now'
    if (ms < hour) return `${Math.floor(ms / minute)}m`
    const date = new Date(at)
    const today = new Date(now)
    const days = Math.round((new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime() - new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()) / day)
    if (days <= 0) return formatClock(at, false)
    if (days === 1) return 'Yest.'
    return days < 7 ? weekdays[date.getDay()] : formatMonthDay(at)
  },
  waiting: {
    title: 'Waiting for you',
    count: (count) => (count === 1 ? '1 thing waits for you' : `${count} things wait for you`),
    more: (count) => `${count} more`,
    less: 'Show fewer',
    shortcut: (mac) => (mac ? '⌘J' : 'Ctrl+J'),
    kinds: { approval: 'Needs your approval', question: 'Asks you', message: 'A message' },
    wants: { command: 'Run a command', file_change: 'Edit files', tool: 'Use a tool', network: 'Use the network', other: 'Do something', manage: 'Change a project or Agent' },
    inTask: (who, number) => `${who} · #${number}`,
    from: (who, what) => `${who} · ${what}`,
    wroteWords: 'wrote to you',
    wrote: (who, task) => (task ? `${who} wrote to you · ${task}` : `${who} wrote to you`),
  },
  line: {
    approval: 'Stopped for your approval',
    question: 'Waits for your answer',
    command: (text) => `Running ${text}`,
    tool: (text) => `Using ${text}`,
    thinking: 'Thinking',
    inTask: (number, step) => (step ? `Working on #${number}: ${step}` : `Working on #${number}`),
    waitsInTask: (number, step) => (step ? `Waits for you in #${number}: ${step}` : `Waits for you in #${number}`),
    failed: (text) => (text ? `Not finished: ${text}` : 'Not finished'),
    restarted: 'Cut off: the server restarted',
    done: 'Done',
    never: 'No messages yet',
    sleeping: (at) => `Asleep until ${formatDayClock(at)}`,
  },
  status: {
    wait: 'Waits for you',
    busy: 'Working',
    failed: 'Not finished, not seen yet',
    fresh: 'New reply, not seen yet',
    sleep: 'Asleep',
    ago: (time) => `Last reply: ${time}`,
  },
  task: {
    heading: 'Tasks',
    list: (name) => `Active tasks of ${name}`,
    label: (number, title) => `#${number} ${title}`,
    preparing: 'Getting ready',
    doing: (who, step) => `${who}: ${step}`,
    doingStep: (step) => step,
    several: (count) => `${count} steps at once`,
    waitsAt: (step) => (step ? `${step} waits for you` : 'Waits for you'),
    waits: (step) => (step ? `${step} is waiting` : 'Waiting'),
    blocked: 'Blocked',
    more: (count) => (count === 1 ? '1 more task' : `${count} more tasks`),
    steps: (done, total) => `${done} of ${total} steps done`,
    status: { wait: 'Waits for you', busy: 'Working', failed: 'Blocked', fresh: 'New message, not seen yet', rest: 'Waiting' },
    created: (time) => `Created: ${time}`,
  },
  project: {
    waits: 'Something in it waits for you',
    agents: (count) => (count === 1 ? '1 Agent' : `${count} Agents`),
  },
  create: {
    button: 'New',
    label: 'New…',
    shortcut: '⌘N',
    message: (name) => `Message ${name}`,
    messageHint: (project) => `Manager of ${project}`,
    agent: 'New Agent',
    agentHint: (project) => `In ${project}`,
    platformAgent: 'New platform Agent',
    project: 'New project',
  },
  search: 'Search',
  ask: {
    wants: {
      command: 'Wants to run a command',
      file_change: 'Wants to edit files',
      tool: 'Wants to use a tool',
      network: 'Wants to use the network',
      other: 'Wants to do something',
      manage: 'Wants to change a project or Agent',
    },
    ago: (ms) => (ms < minute ? 'just now' : ms < hour ? `${Math.floor(ms / minute)} min ago` : ms < day ? `${Math.floor(ms / hour)} h ago` : `${Math.floor(ms / day)} d ago`),
    inTask: (who, number, title) => `${who} · #${number} ${title}`,
    openChat: 'Open chat',
    openTask: 'Open task',
    rejectWith: 'Not this? Tell it what to do instead',
    rejectNoted: 'Not this? Write down why',
    write: 'Or write your own answer',
    writeOnly: 'Write your answer',
    send: 'Send',
    wrote: (who) => `${who} wrote to you`,
    writeBack: 'Write back',
    gotIt: 'Got it',
    sent: (words) => `Sent: ${words}`,
    stepClosed: 'This step takes no messages now, so this was not sent.',
    position: (index, total) => `${index} / ${total}`,
    loading: 'Loading…',
    gone: 'This no longer waits for you.',
    elsewhere: 'Already answered elsewhere.',
    elsewhereAs: (outcome) => `Already answered elsewhere: ${outcome}.`,
    boxHint: 'Sending rejects it and tells the Agent this',
    chooseHint: 'Pick one, or write below',
    questionPointer: 'Waiting for your answer below',
    writeHint: 'Write your answer below',
  },
}
