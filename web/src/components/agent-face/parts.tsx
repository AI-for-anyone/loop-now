import type { SVGProps } from 'react'
import { INK } from './colors'
import { AT_WORK, lookAround } from './look-around'
import type { AgentMood } from './mood'

// What the characters share: eyes, a mouth, cheeks and the marks beside the head. All in the characters' box of 48 x 48.

const line: SVGProps<SVGPathElement> = { fill: 'none', stroke: INK, strokeLinecap: 'round' }

// Eyes at the given x positions: closed when asleep, laughing when something is finished, looking up at the person while waiting,
// looking around at work, and otherwise a little to the right, towards the Agent's name. `dots` are eyes without a white.
export function Eyes({ xs, y, r, mood, dots = false }: { xs: number[]; y: number; r: number; mood: AgentMood; dots?: boolean }) {
  if (mood === 'sleep' || mood === 'happy') {
    const [rise, bend, width] = mood === 'sleep' ? [0, r * 0.95, 2.4] : [r * 0.4, -r * 1.35, 2.6]
    return xs.map((x) => <path key={x} {...line} strokeWidth={width} d={`M${x - r * 0.85} ${y + rise}q${r * 0.85} ${bend} ${r * 1.7} 0`} />)
  }
  const pupil = dots ? r : r * 0.6
  const aside = dots ? 0 : r * 0.26
  const up = mood === 'wait' ? y - r * 0.3 : y
  const pupils = xs.map((x) => (
    <g key={x}>
      <circle cx={x + aside} cy={up} r={pupil} fill={INK} />
      <circle cx={x + aside + pupil * 0.32} cy={up - pupil * 0.36} r={pupil * 0.33} fill="#fff" />
    </g>
  ))
  return (
    <>
      {!dots && xs.map((x) => <circle key={x} cx={x} cy={y} r={r} fill="#fff" />)}
      {mood === 'busy' ? (
        <g data-eyes ref={lookAround} transform={AT_WORK}>
          {pupils}
        </g>
      ) : (
        <g data-eyes>{pupils}</g>
      )}
    </>
  )
}

// A smile, or a small round mouth while waiting.
export function Smile({ x, y, width, mood }: { x: number; y: number; width: number; mood: AgentMood }) {
  if (mood === 'wait') return <ellipse cx={x} cy={y + 1} rx={width * 0.3} ry={width * 0.36} fill={INK} />
  return <path {...line} strokeWidth="2.1" d={`M${x - width / 2} ${y}q${width / 2} ${width * 0.5} ${width} 0`} />
}

export function Cheeks({ xs, y }: { xs: [number, number]; y: number }) {
  return (
    <g fill="#fff" opacity=".28">
      {xs.map((x) => (
        <circle key={x} cx={x} cy={y} r="2.6" />
      ))}
    </g>
  )
}

// Beside the head: an exclamation mark while the Agent waits for the person, a small z while it sleeps.
export function MoodMark({ mood }: { mood: AgentMood }) {
  if (mood === 'wait') return <path fill="none" stroke="#FBBF24" strokeWidth="4.2" strokeLinecap="round" d="M43 4v7M43 17.5h.01" />
  if (mood === 'sleep') return <path fill="none" stroke="#9AA6BC" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" d="M39 3h5l-5 5.5h5" />
  return null
}
