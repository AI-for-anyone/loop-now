// The characters of Agents: little monsters, drawn in components/agent-face. Adding, removing or moving an entry of either list
// gives every Agent another face.
export const AGENT_KINDS = [
  'ghost', 'cat', 'bear', 'frog', 'bunny', 'cactus', 'cyclops', 'alien',
  'chick', 'mushroom', 'cloud', 'urchin', 'dragon', 'drop', 'penguin', 'bull',
] as const
export const AGENT_COLORS = ['coral', 'amber', 'lime', 'mint', 'sky', 'blue', 'violet', 'pink', 'sand', 'slate'] as const

export type AgentKind = (typeof AGENT_KINDS)[number]
export type AgentColor = (typeof AGENT_COLORS)[number]

function fnv1a(id: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < id.length; i++) {
    hash ^= id.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash
}

// Which character an Agent is, from its id alone: the same everywhere and for good. One number out of all the pairs, so that a kind
// comes in every color; the last bits of FNV-1a depend only on the last bits of each character, so they are mixed first.
export function agentFace(id: string): { kind: AgentKind; color: AgentColor } {
  let hash = fnv1a(id)
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b)
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35)
  const pair = ((hash ^ (hash >>> 16)) >>> 0) % (AGENT_KINDS.length * AGENT_COLORS.length)
  return { kind: AGENT_KINDS[pair % AGENT_KINDS.length], color: AGENT_COLORS[Math.floor(pair / AGENT_KINDS.length)] }
}

export interface ProjectAvatarPalette {
  name: string
  light: { bg: string; fg: string }
  dark: { bg: string; fg: string }
}

// Curated per-project monogram palettes (10 distinct hues) so every project has a recognizable colored emblem.
export const PROJECT_AVATAR_PALETTES: readonly ProjectAvatarPalette[] = [
  { name: 'cobalt', light: { bg: 'rgba(0, 102, 219, 0.14)', fg: '#0055BA' }, dark: { bg: 'rgba(59, 158, 255, 0.22)', fg: '#7CC0FF' } },
  { name: 'violet', light: { bg: 'rgba(121, 40, 202, 0.13)', fg: '#6B21A8' }, dark: { bg: 'rgba(168, 85, 247, 0.22)', fg: '#D8B4FE' } },
  { name: 'teal', light: { bg: 'rgba(13, 148, 136, 0.14)', fg: '#0F766E' }, dark: { bg: 'rgba(45, 212, 191, 0.20)', fg: '#5EEAD4' } },
  { name: 'amber', light: { bg: 'rgba(217, 119, 6, 0.15)', fg: '#B45309' }, dark: { bg: 'rgba(251, 191, 36, 0.20)', fg: '#FCD34D' } },
  { name: 'rose', light: { bg: 'rgba(225, 29, 72, 0.13)', fg: '#BE123C' }, dark: { bg: 'rgba(251, 113, 133, 0.22)', fg: '#FDA4AF' } },
  { name: 'indigo', light: { bg: 'rgba(79, 70, 229, 0.14)', fg: '#4338CA' }, dark: { bg: 'rgba(129, 140, 248, 0.22)', fg: '#A5B4FC' } },
  { name: 'emerald', light: { bg: 'rgba(16, 185, 129, 0.14)', fg: '#047857' }, dark: { bg: 'rgba(52, 211, 153, 0.20)', fg: '#6EE7B7' } },
  { name: 'orange', light: { bg: 'rgba(234, 88, 12, 0.14)', fg: '#C2410C' }, dark: { bg: 'rgba(251, 146, 60, 0.22)', fg: '#FDBA74' } },
  { name: 'sky', light: { bg: 'rgba(2, 132, 199, 0.14)', fg: '#0369A1' }, dark: { bg: 'rgba(56, 189, 248, 0.22)', fg: '#7DD3FC' } },
  { name: 'fuchsia', light: { bg: 'rgba(192, 38, 211, 0.13)', fg: '#A21CAF' }, dark: { bg: 'rgba(232, 121, 249, 0.22)', fg: '#F0ABFC' } },
] as const

// Extract a crisp 1-2 character monogram from a project name:
// - Multi-word / kebab / snake / camel names take the initials of the first two segments (e.g. "loop-now" -> "LN", "docsSite" -> "DS").
// - Single ASCII words take the first two letters ("backend" -> "BA").
// - CJK or non-Latin names take the first character ("默认项目" -> "默").
export function projectMonogram(name: string): string {
  const trimmed = name.trim()
  if (!trimmed) return '?'
  const firstChar = Array.from(trimmed)[0] ?? '?'
  if (!/[A-Za-z0-9]/.test(firstChar)) return firstChar
  const parts = trimmed
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[\s\-_./]+/)
    .filter(Boolean)
  if (parts.length >= 2) {
    return `${Array.from(parts[0])[0] ?? ''}${Array.from(parts[1])[0] ?? ''}`.toUpperCase()
  }
  return Array.from(parts[0] ?? trimmed).slice(0, 2).join('').toUpperCase()
}

export function projectAvatarPalette(key: string): ProjectAvatarPalette {
  return PROJECT_AVATAR_PALETTES[fnv1a(key) % PROJECT_AVATAR_PALETTES.length]
}
