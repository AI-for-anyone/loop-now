// The person's name as the Guide's Prompt uses it: the hello world page greets them by it. It goes into a JSON string in the
// Guide's message to lead (the task's step prompt), so it is escaped for that string (quotes, backslashes, line breaks), and the
// step reads their exact name once lead's JSON is parsed. Nothing but spaces means no name (the page then says “Hello, world”).
export function personForPrompt(name: string | null): string | null {
  const kept = name?.trim()
  return kept ? JSON.stringify(kept).slice(1, -1) : null
}
