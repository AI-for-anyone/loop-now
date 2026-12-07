import type { Messages } from '..'
import { plural } from '../format'

export const shell = {
  nav: 'Main navigation',
  global: 'Global',
  search: {
    global: 'Search projects and Agents',
    placeholder: 'Search',
    noMatch: 'No matching projects or Agents',
    shortcut: '⌘K',
  },
  items: {
    overview: 'Overview',
    tasks: 'Tasks',
    terminal: 'Terminal',
    folder: 'Project folder',
    projectSettings: 'Project settings',
    plugins: 'Plugin market',
    skills: 'Skills library',
    stats: 'Stats',
    identities: 'External identities',
    settings: 'Global settings',
  },
  activeTasks: (count: number, running: number, waiting: number) => {
    const parts = [running > 0 ? `${running} running` : '', waiting > 0 ? `${waiting} waiting for a reply` : ''].filter(Boolean)
    return `${count} ${plural('en-US', count, { one: 'task', other: 'tasks' })} in progress${parts.length > 0 ? ` (${parts.join(', ')})` : ''}`
  },
  groups: {
    agents: 'Agents',
    projects: 'Projects',
    platformAgents: 'Platform Agents',
    platform: 'Platform',
  },
  tree: {
    newProject: 'New project',
    expandProject: (name: string) => `Expand ${name}`,
    collapseProject: (name: string) => `Collapse ${name}`,
    projectAgents: (name: string) => `Agents in ${name}`,
    newAgentIn: (name: string) => `New Agent in ${name}`,
    newPlatformAgent: 'New platform Agent',
    projectActions: (name: string) => `Actions for ${name}`,
  },
  userMenu: {
    trigger: (name: string) => `Account and settings: ${name}`,
    settings: 'Settings',
    signedInLine: (online: boolean, stateLabel: string) => (online ? 'Loop Now account · Local online' : `Loop Now account · ${stateLabel}`),
    signedInHeader: 'Signed in to Loop Now account',
    notSignedIn: 'Not signed in',
    connectedLocal: 'Connected to local service',
  },
  update: {
    label: 'New version',
    downloaded: (version: string) => `Version ${version} downloaded — restart to update`,
    restart: 'Restart and update',
    restarting: 'Restarting…',
  },
  chips: {
    busy: 'Replying',
  },
  noProjects: 'No projects yet',
  menu: 'Open navigation',
  closeMenu: 'Close navigation',
  settingsShortcut: (mac: boolean) => (mac ? '⌘,' : 'Ctrl+,'),
  sidebarShortcut: (mac: boolean) => (mac ? '⌘B' : 'Ctrl+B'),
  paletteShortcut: (mac: boolean) => (mac ? '⌘K' : 'Ctrl+K'),
  routeError: {
    title: 'Something went wrong',
    hint: 'This page ran into an unexpected error. You can return to Overview or reload.',
    home: 'Back to overview',
    reload: 'Reload',
  },
  collapseNav: 'Collapse navigation',
  expandNav: 'Expand navigation',
  palette: {
    title: 'Command palette',
    open: 'Open command palette',
    placeholder: 'Jump to project, Agent, or page…',
    empty: 'No matching results',
    groups: {
      projects: 'Projects',
      agents: 'Agents',
      pages: 'Pages',
    },
    hints: {
      navigate: 'Navigate',
      select: 'Open',
      close: 'Close',
      current: 'Current',
    },
  },
  resizeSidebar: 'Resize sidebar',
  breadcrumb: 'Breadcrumb',
  agentCrumb: 'Agent',
  platformAgentCrumb: 'Platform Agent',
} satisfies Messages['shell']
