import { inMobileApp } from '@/features/mobile/mobile-app'

// The phone app opens on the conversation the person had open last, not on the overview: the console remembers the last
// Agent chat it showed inside the app and goes there when the app opens it at "/".

const KEY = 'loop-now.phone.lastChat'
const CHAT = /^\/(p\/[^/]+|platform)\/agents\/[^/]+\/chat$/

export const lastChat = {
  read(): string | null {
    try {
      const value = window.localStorage.getItem(KEY)
      return value && CHAT.test(value) ? value : null
    } catch {
      return null
    }
  },
  write(pathname: string) {
    if (!CHAT.test(pathname)) return
    try {
      window.localStorage.setItem(KEY, pathname)
    } catch {
      // Without storage the app opens on the overview, as before.
    }
  },
  clear(pathname?: string) {
    try {
      if (pathname === undefined || window.localStorage.getItem(KEY) === pathname) window.localStorage.removeItem(KEY)
    } catch {
      // Nothing stored.
    }
  },
}

let launched = false

// Where the console should go instead of where it was opened, once per page load: the last chat, when the phone app opened the
// console at its root. Later visits to "/" (the overview tile) stay where they are.
export function takeLaunchTarget(pathname: string, search: string, hash: string): string | null {
  if (launched) return null
  launched = true
  if (!inMobileApp() || pathname !== '/' || search !== '' || hash !== '') return null
  return lastChat.read()
}

// For tests: forget that this page load was handled.
export function resetLaunchForTests() {
  launched = false
}
