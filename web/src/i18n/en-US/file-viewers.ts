import type { Messages } from '..'

// What the file panel shows a file with (features/file-panel/viewers). The panel around it is in file-panel.
export const fileViewers: Messages['fileViewers'] = {
  placeholder: (name) => `${name} can't be shown here yet`,
}
