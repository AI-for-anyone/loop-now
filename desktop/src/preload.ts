// window.loopNowDesktop in the console page (for the page-side types and usage see web/src/features/desktop/desktop.ts).
// It only forwards calls to the main process; the main process verifies that a call comes from the console page served by the server and
// checks its content.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'

contextBridge.exposeInMainWorld('loopNowDesktop', {
  // The shell's platform: the page uses it to decide whether to leave a drag area at the top (only macOS hides the system title bar).
  platform: process.platform,
  notify: (notification: unknown) => ipcRenderer.send('loop-now:notify', notification),
  setBadge: (count: unknown) => ipcRenderer.send('loop-now:badge', count),
  setAppearance: (appearance: unknown) => ipcRenderer.send('loop-now:appearance', appearance),
  // Shows the system's own dialog for a folder or file and resolves to the full path, or null when cancelled (see pick-path.ts; the
  // sandboxed preload can't import the channel name from there).
  pickPath: (request: unknown) => ipcRenderer.invoke('loop-now:pick-path', request),
  // Checks whether loopctl is installed for this user's terminal and installs it on demand (see cli.ts).
  cliStatus: () => ipcRenderer.invoke('loop-now:cli-status'),
  installCli: () => ipcRenderer.invoke('loop-now:cli-install'),
  // A new version of the app: what the shell knows about it with the switch for automatic updates, every change, and "Restart and Update"
  // (see updates.ts; the main process asks the person first when Agents are working).
  updateStatus: () => ipcRenderer.invoke('loop-now:update-status'),
  onUpdateStatus: (listener: (status: unknown) => void) => {
    const handler = (_event: IpcRendererEvent, status: unknown) => listener(status)
    ipcRenderer.on('loop-now:update-status', handler)
    return () => void ipcRenderer.removeListener('loop-now:update-status', handler)
  },
  installUpdate: () => ipcRenderer.invoke('loop-now:update-install'),
  // When the switch "Download and install updates automatically" is off: download the version offered; and the switch itself.
  downloadUpdate: () => ipcRenderer.invoke('loop-now:update-download'),
  setAutoUpdate: (on: unknown) => ipcRenderer.invoke('loop-now:update-automatic', on),
  onNavigate: (listener: (path: string) => void) => {
    const handler = (_event: IpcRendererEvent, path: string) => listener(path)
    ipcRenderer.on('loop-now:navigate', handler)
    return () => void ipcRenderer.removeListener('loop-now:navigate', handler)
  },
})
