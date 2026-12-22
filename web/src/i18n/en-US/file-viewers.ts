import type { Messages } from '..'

// What the file panel shows a file with (features/file-panel/viewers). The panel around it is in file-panel.
export const fileViewers: Messages['fileViewers'] = {
  failed: "This file can't be read right now.",
  notText: "This file isn't text, so it can't be shown here.",
  empty: 'This file is empty.',
  markdown: {
    large: (size) => `This document is ${size}. Laying it out may take long, so here is its source first.`,
    anyway: 'Lay it out anyway',
  },
  image: { broken: "This picture can't be shown." },
  media: { broken: "This file can't be played here." },
  table: {
    row: 'Row number',
    columns: (shown, total) => `Showing the first ${shown} of ${total} columns.`,
  },
  page: {
    openSite: (site) => `Open ${site}?`,
    writeTo: (address) => `Write to ${address}?`,
    leaves: 'A link in this page goes somewhere else. The full address:',
    open: 'Open in browser',
    left: (site) => `This page tried to go to ${site}, which is not shown here.`,
    again: 'Show the page again',
  },
  pdf: {
    broken: "This PDF can't be opened. The file may be damaged.",
    locked: 'This PDF has a password. Open it in the browser.',
    controls: 'PDF page and zoom',
    page: 'Page',
    pages: (total) => `/ ${total}`,
    zoomIn: 'Zoom in',
    zoomOut: 'Zoom out',
    fitWidth: 'Fit width',
  },
}
