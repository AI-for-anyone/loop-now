import { useState, type ReactNode } from 'react'

// What waits for the person on top of a message box, in one block with it.
export interface BoxAskHandle {
  // Answers with the text of the box; false when it did not go through (the ask shows why, the text stays).
  answer: (text: string) => Promise<boolean>
}

export interface BoxAsk {
  id: string
  node: ReactNode
  // Text sent from the box answers it; null when the text stays an ordinary message (the Agent would not be told).
  answer: ((text: string) => Promise<boolean>) | null
  skip?: () => Promise<void>
  placeholder: string
  // What sending does, while there is text to send; nothing when it goes without saying.
  hint?: string
}

// Whether the text in the box answers what waits. Never a message that was being written before the ask came, a command, or a message with
// images: those go where they were meant to go.
export function useBoxAsk(ask: BoxAsk | undefined, text: string, hasImages: boolean): BoxAsk | null {
  const empty = text.trim() === ''
  const [seen, setSeen] = useState<{ id: string | null; writing: boolean }>({ id: null, writing: false })
  const id = ask?.id ?? null
  if (seen.id !== id) setSeen({ id, writing: id !== null && !empty })
  else if (seen.writing && empty) setSeen({ id, writing: false })
  return ask?.answer && seen.id === id && !seen.writing && !hasImages && !text.trimStart().startsWith('/') ? ask : null
}
