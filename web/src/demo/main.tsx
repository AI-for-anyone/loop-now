// The demo console's entry (vite.demo.config.ts uses it instead of src/main.tsx): put the in-page API in place, then start
// the console as usual.
import { installDemo } from './install'
import { ids, PROJECT_NAME } from './world'

installDemo()

// The demo opens on builder's conversation, where a reply waits for an approval; the rest is one tap away.
const base = import.meta.env.BASE_URL
if (window.location.pathname === base || `${window.location.pathname}/` === base) {
  window.history.replaceState(null, '', `${base}p/${PROJECT_NAME}/agents/${ids.builder}/chat${window.location.search}`)
}

void import('../main')
