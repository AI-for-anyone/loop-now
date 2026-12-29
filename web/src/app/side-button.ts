// The one button that folds the left side and opens it again. It never moves: it stands over the page, in line with the marks of the tree,
// or right of the window's own three buttons where macOS puts them into the page. Its middle is 32 px from the top, like the middle of a
// page's bar (8 px of desk, then a bar of 48) and of the window's buttons (desktop/src/platform.ts).
const SIZE = 28
const GAP = 8

export const sideButtonLeft = (windowButtons: boolean) => (windowButtons ? 84 : 10)

// Where what stands beside the button begins: the brand while the left side is open, the page's title while it is folded.
export const besideSideButton = (windowButtons: boolean) => sideButtonLeft(windowButtons) + SIZE + GAP

// The left padding of a page's first bar in the wide layout: its own, or the room the button needs (--side-room and .side-room, see
// index.css).
export const barLeadClass = 'side-room nav:pl-[max(24px,var(--side-room))]'
