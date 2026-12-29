import type { Messages } from '..'

// What the console says about drawings before there is one; the rest comes with the first of them (./drawing-parts).
export const drawings: Messages['drawings'] = {
  create: 'New drawing',
  createProgress: 'New progress drawing',
  untitled: 'Untitled',
  toolsFailed: 'The drawing tools could not be loaded. Reload the page to try again.',
}
