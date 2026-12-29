// The editor's own fonts come from the console's address, never from another site (scripts/excalidraw-files.ts puts them there). The editor
// reads this when it draws the first text, so it has to be set before.
declare global {
  interface Window {
    EXCALIDRAW_ASSET_PATH?: string | string[]
  }
}

window.EXCALIDRAW_ASSET_PATH = new URL(`${import.meta.env.BASE_URL}${import.meta.env.VITE_LOOP_NOW_DRAWING_FILES ?? ''}`, window.location.href).href

export {}
