import { config } from '@/config'

// An image Loop Now kept of a tool call (TimelineTool.images), such as a browser screenshot.
export const toolImageURL = (id: string) => `${config.apiBase}/tool-images/${encodeURIComponent(id)}`
