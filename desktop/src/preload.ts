// window.loopNowDesktop in the console page (for the page-side types and usage see web/src/features/desktop/desktop.ts).
// It only forwards calls to the main process; the main process verifies that a call comes from the console page served by the server and
// checks its content.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'

// How many of the page's listeners take the question before "Restart and Update"; the main process asks in the page only while some do.
let questionListeners = 0

// Whether the window is in full screen: asked for before the page is there, so that the page knows it before it shows anything.
let fullScreen = false
ipcRenderer.on('loop-now:full-screen', (_event: IpcRendererEvent, on: boolean) => (fullScreen = on))
ipcRenderer.send('loop-now:full-screen')

contextBridge.exposeInMainWorld('loopNowDesktop', {
  // The shell's platform: the page uses it to decide whether to leave a drag area at the top (only macOS hides the system title bar).
  platform: process.platform,
  notify: (notification: unknown) => ipcRenderer.send('loop-now:notify', notification),
  setBadge: (count: unknown) => ipcRenderer.send('loop-now:badge', count),
  setAppearance: (appearance: unknown) => ipcRenderer.send('loop-now:appearance', appearance),
  // Whether the window is in full screen, where macOS puts away its three round buttons: told right away and at every change (see
  // window.ts).
  onFullScreen: (listener: (on: boolean) => void) => {
    const handler = (_event: IpcRendererEvent, on: boolean) => listener(on)
    listener(fullScreen)
    ipcRenderer.on('loop-now:full-screen', handler)
    return () => void ipcRenderer.removeListener('loop-now:full-screen', handler)
  },
  // Shows the system's own dialog for a folder or file and resolves to the full path, or null when cancelled (see pick-path.ts; the
  // sandboxed preload can't import the channel name from there).
  pickPath: (request: unknown) => ipcRenderer.invoke('loop-now:pick-path', request),
  // Checks whether loopctl is installed for this user's terminal and installs it on demand (see cli.ts).
  cliStatus: () => ipcRenderer.invoke('loop-now:cli-status'),
  installCli: () => ipcRenderer.invoke('loop-now:cli-install'),
  // A new version of the app: what the shell knows about it (offered, downloading with its progress, a failed download, downloaded) with
  // the switch for automatic updates, every change, and "Restart and Update" (see updates.ts UpdateView; the main process asks the person
  // first when Agents are working).
  updateStatus: () => ipcRenderer.invoke('loop-now:update-status'),
  onUpdateStatus: (listener: (status: unknown) => void) => {
    const handler = (_event: IpcRendererEvent, status: unknown) => listener(status)
    ipcRenderer.on('loop-now:update-status', handler)
    return () => void ipcRenderer.removeListener('loop-now:update-status', handler)
  },
  installUpdate: () => ipcRenderer.invoke('loop-now:update-install'),
  // The question before "Restart and Update", which the page shows while it listens (see question.ts; the sandboxed preload can't import
  // the channel names from there): a question { id, message, detail, cancel, confirm } or { id, closed: true }, and the page's answer.
  onUpdateQuestion: (listener: (question: unknown) => void) => {
    const handler = (_event: IpcRendererEvent, question: unknown) => listener(question)
    ipcRenderer.on('loop-now:update-question', handler)
    if (++questionListeners === 1) ipcRenderer.send('loop-now:update-question-listening', true)
    let subscribed = true
    return () => {
      if (!subscribed) return
      subscribed = false
      ipcRenderer.removeListener('loop-now:update-question', handler)
      if (--questionListeners === 0) ipcRenderer.send('loop-now:update-question-listening', false)
    }
  },
  answerUpdateQuestion: (id: unknown, restart: unknown) => ipcRenderer.send('loop-now:update-question-answer', { id, restart }),
  // "Download and Update" for the version offered (the switch "Download and install updates automatically" is off unless the person
  // turned it on); and the switch itself.
  downloadUpdate: () => ipcRenderer.invoke('loop-now:update-download'),
  setAutoUpdate: (on: unknown) => ipcRenderer.invoke('loop-now:update-automatic', on),
  // The person's confirmation of a change only they may make here (turning the terminal on, allowing a device to use it): the shell shows
  // the system's prompt (Touch ID or the login password) and resolves to { confirmation } for the page to send with the change, or
  // { error } (see confirm.ts; the sandboxed preload can't import the channel name from there).
  confirmChange: (request: unknown) => ipcRenderer.invoke('loop-now:confirm', request),
  onNavigate: (listener: (path: string) => void) => {
    const handler = (_event: IpcRendererEvent, path: string) => listener(path)
    ipcRenderer.on('loop-now:navigate', handler)
    return () => void ipcRenderer.removeListener('loop-now:navigate', handler)
  },
})
