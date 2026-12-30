import type { Messages } from '..'
import { plural } from '../format'

const agentCount = (count: number) => `${count} ${plural('en-US', count, { one: 'Agent', other: 'Agents' })}`

export const projects = {
  switcher: {
    isDefault: 'Default',
    agentCount: (count: number) => agentCount(count),
  },
  empty: {
    projectNote: 'An Agent belongs to the project it was created in, for good.',
    platformTitle: 'The platform has no Agents yet.',
    platformNote: "Platform-owned Agents don't belong to any project.",
  },
  create: {
    title: 'New project',
    name: 'Project name',
    hint: 'The name appears in addresses, e.g. /p/model-access/agents.',
    submit: 'Create',
    submitting: 'Creating…',
    nameRequired: 'Enter a project name',
    nameConflict: 'A project with this name already exists. Pick another.',
  },
  notFound: {
    title: (name: string) => `Can't find project "${name}"`,
    body: 'It may have been renamed or deleted. Use the sidebar to find other projects.',
  },
  deleted: {
    stamp: 'Deleted',
    title: (name: string) => `Project "${name}" was deleted`,
    body: 'It was deleted elsewhere; its Agents are hidden from the list.',
  },
  renamed: (from: string, to: string) => `Project "${from}" was renamed to "${to}" elsewhere; the address has been updated.`,
  renamedDismiss: 'Got it',
  overview: {
    range: 'Scope',
    all: 'All',
    projectGroup: 'Projects',
    platform: 'Platform',
    missingOption: (name: string) => `${name} (not found)`,
    notFoundTitle: (name: string) => `Can't find project "${name}"`,
    notFoundBody: 'It may have been renamed or deleted.',
    backToAll: 'Back to all',
    emptyProject: {
      title: (name: string) => `"${name}" has no Agents yet.`,
      body: "Once you create an Agent, this shows only this project's run status, usage, and issues.",
      action: (name: string) => `Go to the Agents in "${name}"`,
    },
    emptyPlatform: {
      title: 'The platform has no Agents yet.',
      body: "Once you create a platform Agent, this shows only the platform's run status, usage, and issues.",
      action: 'Go to platform Agents',
    },
    deletedProject: 'Deleted project',
  },
  toDefault: 'Go to the default project',
  home: {
    kindLabel: 'Project',
    tabsLabel: (name: string) => `${name} sections`,
    tabs: {
      overview: 'Overview',
      tasks: 'Tasks',
      folder: 'Folder',
      settings: 'Settings',
    },
    localFolder: (path: string, more: number) => (more > 0 ? `Local folder ${path} (+${more} more)` : `Local folder ${path}`),
    summaryLabel: 'Project summary',
    cards: {
      needsYou: 'Needs you',
      activeTasks: 'Active tasks',
      blockedNote: (count: number) => `${count} blocked`,
      todayUsage: "Today's usage",
    },
    activeTasksTitle: 'Active tasks',
    viewAllTasks: 'View all tasks',
    agentsTitle: 'Project Agents',
    emptyAgents: 'No Agents in this project yet.',
    agentStates: {
      needsReply: 'Needs reply',
      replying: 'Replying',
      sleeping: 'Sleeping',
      idle: 'Idle',
    },
    taskRef: (number: number, step: string | null) => (step ? `Task #${number} · ${step}` : `Task #${number}`),
  },
  settings: {
    defaultBadge: 'Default project',
    title: 'Project settings',
    tabs: {
      nav: 'Project settings sections',
      general: 'General',
      context: 'Prompt & Context',
      credentials: 'Credentials',
      plugins: 'Plugins',
      danger: 'Danger',
    },
    folderCard: {
      open: 'Open project folder',
    },
    accounts: {
      verify: 'Verify',
      hideVerify: 'Hide verification',
      relogin: 'Re-login',
      hideRelogin: 'Hide login',
    },
    name: {
      title: 'Project name',
      id: 'Project ID',
      label: 'Project name',
      hint: "Renaming changes the addresses of the project's Agents; the old addresses stop working.",
      saved: 'Saved',
      movedTo: 'Address changed to',
    },
    manager: {
      title: 'Manager',
      intro: "Pick one of this project's Agents as its Manager. A project has at most one, and you can change it any time, even while the Agent is busy.",
      none: 'This project has no Manager yet',
      choose: 'Assign Manager',
      change: 'Change Manager',
      placeholder: 'Choose an Agent',
      filter: 'Filter Agents by name',
      noMatch: 'No matching Agents',
      clear: 'Remove Manager',
      assigned: (name: string) => `"${name}" is now the Manager`,
      cleared: 'Manager removed',
      noAgents: 'The project has no Agents yet. Create one first.',
      createAgent: 'Create an Agent',
    },
    danger: {
      title: 'Delete project',
      notes: [
        "This can't be undone. Deleting the project also deletes its Agents, their chats and built-in folders, and the project's shared accounts and credentials.",
        'Your local folders, past task records, sent messages, and usage stats will be kept.',
        'You can reuse the project name.',
        'All Agents must be idle and all tasks must have ended, including sleeping tasks.',
      ],
      action: 'Delete this project',
      confirmTitle: (name: string) => `Delete project "${name}"?`,
      confirmBody: (count: number) =>
        count > 0
          ? `This can't be undone. The project's ${agentCount(count)}, their chats and built-in folders, and the project's shared accounts and credentials will be deleted. Your local folders, past task records, sent messages, and usage stats will be kept. You can reuse the project name.`
          : "This can't be undone. This project has no Agents. Its shared accounts and credentials will be deleted. Your local folders, past task records, sent messages, and usage stats will be kept. You can reuse the project name.",
      confirm: 'Delete project',
      notIdleTitle: "Some Agents in the project aren't idle, so the project wasn't deleted.",
      notIdleBody: "Wait for these Agents' replies and queued messages to finish, then delete the project:",
      busyList: 'Agents that are not idle',
      openChat: 'Open chat',
      openChatOf: (name: string) => `Open chat with "${name}"`,
      defaultNote: "The default project can't be deleted, but it can be renamed.",
    },
  },
} satisfies Messages['projects']
