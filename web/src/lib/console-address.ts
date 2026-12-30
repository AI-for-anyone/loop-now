import { matchPath } from 'react-router'

// The addresses that are pages of the console, as app/routes.tsx has them (console-address.test.ts compares the two).
const PAGES = [
  '/',
  '/p/:projectName/*',
  '/platform/*',
  '/start',
  '/import',
  '/agents/*',
  '/tasks',
  '/skills/:skillId?',
  '/inbox/:threadId?',
  '/identities/:identityId?/:tab?',
  '/plugins/:pluginId?/:tab?',
  '/stats',
  '/settings/:tab?',
  '/terminal/:terminalId?',
  '/pair',
  '/drawings/:drawingId?',
]

// Whether an address somebody wrote is a page of the console. Any other address without a host (a relative path, a path on this
// computer) is no page at all: following it would load the console again at a place that does not exist.
export function isConsoleAddress(address: string): boolean {
  const path = address.replace(/[?#].*$/s, '')
  return path.startsWith('/') && !/^\/[/\\]/.test(path) && PAGES.some((page) => matchPath(page, path) !== null)
}
