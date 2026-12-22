// Right-side file panel width bounds and per-browser persistence. The conversation keeps at least 420px when docked; narrower viewports
// switch the panel to an overlay over the main area.
export const FILE_PANEL_WIDTH_STORAGE_KEY = 'loop-now.filePanelWidth'
export const FILE_PANEL_WIDTH_DEFAULT = 580
export const FILE_PANEL_WIDTH_MIN = 320
export const FILE_PANEL_CONVERSATION_MIN = 420
export const FILE_PANEL_WIDTH_STEP = 20

export function canDockFilePanel(mainWidth: number): boolean {
  if (!Number.isFinite(mainWidth) || mainWidth <= 0) return false
  return mainWidth >= FILE_PANEL_WIDTH_MIN + FILE_PANEL_CONVERSATION_MIN
}

export function maxFilePanelWidth(mainWidth: number): number {
  if (!Number.isFinite(mainWidth) || mainWidth <= 0) return FILE_PANEL_WIDTH_DEFAULT
  return Math.max(FILE_PANEL_WIDTH_MIN, Math.floor(mainWidth - FILE_PANEL_CONVERSATION_MIN))
}

export function clampFilePanelWidth(width: number, mainWidth: number): number {
  const max = maxFilePanelWidth(mainWidth)
  if (!Number.isFinite(width)) return Math.min(max, Math.max(FILE_PANEL_WIDTH_MIN, FILE_PANEL_WIDTH_DEFAULT))
  return Math.min(max, Math.max(FILE_PANEL_WIDTH_MIN, Math.round(width)))
}

export function parseFilePanelWidth(raw: string | null): number {
  if (raw === null || raw.trim() === '') return FILE_PANEL_WIDTH_DEFAULT
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed <= 0) return FILE_PANEL_WIDTH_DEFAULT
  return Math.max(FILE_PANEL_WIDTH_MIN, Math.round(parsed))
}

export const filePanelWidth = {
  read(): number {
    try {
      return parseFilePanelWidth(window.localStorage.getItem(FILE_PANEL_WIDTH_STORAGE_KEY))
    } catch {
      return FILE_PANEL_WIDTH_DEFAULT
    }
  },
  write(width: number) {
    const clamped = Math.max(FILE_PANEL_WIDTH_MIN, Math.round(width))
    if (!Number.isFinite(clamped)) return
    try {
      window.localStorage.setItem(FILE_PANEL_WIDTH_STORAGE_KEY, String(clamped))
    } catch {
      // When browser storage is unavailable, resize still works for the current session.
    }
  },
  clear() {
    try {
      window.localStorage.removeItem(FILE_PANEL_WIDTH_STORAGE_KEY)
    } catch {
      // Same as above.
    }
  },
}
