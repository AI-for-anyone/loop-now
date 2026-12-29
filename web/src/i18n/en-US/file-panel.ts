import type { Messages } from '..'
import { formatBytes } from './format'

// The panel beside a conversation (features/file-panel), with the files a reply names and the Agent's own pages: its tabs, tools and notes.
// What is inside a file's view is in file-viewers.
export const filePanel: Messages['filePanel'] = {
  label: 'Side panel',
  tabsLabel: 'Side panel tabs',
  newTab: 'New tab',
  open: 'Open',
  pages: {
    folder: 'See and edit its files',
    terminal: 'Run commands on this computer',
    config: 'Prompt, model and tools',
    inbox: 'Messages sent to it',
  },
  show: 'Open side panel',
  hide: 'Hide side panel',
  toggleShortcut: (mac: boolean) => (mac ? '⇧⌘B' : 'Ctrl+Shift+B'),
  preview: 'Preview',
  source: 'Source',
  modeGroup: 'View mode',
  reload: 'Reload',
  showInFolder: 'Show in folder',
  openInBrowser: 'Open in browser',
  expand: 'Fill area',
  restore: 'Restore split',
  close: 'Close panel',
  back: 'Back',
  closeTab: (name: string) => `Close ${name}`,
  resize: 'Resize side panel',
  tabCount: (current: number, total: number) => `${current} / ${total} tabs`,
  notes: {
    deleted: 'This file was deleted. Showing the last loaded version below.',
    tooLarge: (limit: number) => `This file is over ${formatBytes(limit)} and cannot be previewed in the panel.`,
    unreachable: 'Could not reach this file. Try reloading or opening it in the browser.',
  },
}
