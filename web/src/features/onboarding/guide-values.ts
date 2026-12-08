// The person's name as the Guide's Prompt uses it: the hello world page greets them by it. It goes into a JSON string in the
// Guide's message to lead (the task's step prompt), so double quotes, backslashes and line breaks are left out; nothing left means
// no name (the page then says “Hello, world”).
export function personForPrompt(name: string | null): string | null {
  const kept = name?.replace(/["\\\r\n]/g, '').trim()
  return kept ? kept : null
}
