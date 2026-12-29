/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_LOOP_NOW_API_BASE?: string
  readonly VITE_LOOP_NOW_AGENT_LIST_POLL_MS?: string
  readonly VITE_LOOP_NOW_EVENT_RETRY_MIN_MS?: string
  readonly VITE_LOOP_NOW_EVENT_RETRY_MAX_MS?: string
  readonly VITE_LOOP_NOW_UPLOAD_CONCURRENCY?: string
  readonly VITE_LOOP_NOW_OVERVIEW_POLL_MS?: string
  // The folder of the drawing editor's fonts below the base address (scripts/excalidraw-files.ts).
  readonly VITE_LOOP_NOW_DRAWING_FILES?: string
  // '1' in the demo build (vite build --mode demo, see vite.config.ts): the console runs on sample data in the page.
  readonly VITE_LOOP_NOW_DEMO?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
