import { useSyncExternalStore } from 'react'

// Whether the current window matches a media query (e.g. a narrow screen), re-rendering when the window changes. In the test environment
// matchMedia never matches.
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const list = window.matchMedia(query)
      list.addEventListener('change', onChange)
      return () => list.removeEventListener('change', onChange)
    },
    () => window.matchMedia(query).matches,
    () => false,
  )
}

// Narrow screens, where the sidebar folds into the drawer and stubs are hidden (matches Tailwind's max-nav).
export const narrowQuery = '(width < 56.3125rem)'

// Phone and compact screens, where multi-column overview tables switch to stacked cards (matches Tailwind's max-md).
export const phoneQuery = '(width < 48rem)'

// Phones, where the console switches to its phone shell (one top bar, the drawer, docked approvals): held upright (narrower than
// 640px) or turned sideways (a touch screen less than 500px high). Matches the phone: variant in index.css.
export const phoneShellQuery = '(width < 40rem), (max-height: 31.25rem) and (pointer: coarse)'

// A computer's main pointer, a mouse or a trackpad: it can press a row and drag it, where a finger scrolls.
export const finePointerQuery = '(pointer: fine)'

// Whether the phone shell is in use.
export function usePhoneShell(): boolean {
  return useMediaQuery(phoneShellQuery)
}

// A phone turned sideways (short and wide): a docked approval puts "Reject and say why…" in its buttons' row.
export const sidewaysQuery = '(max-height: 31.25rem) and (min-width: 40rem)'
