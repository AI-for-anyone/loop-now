// The task the home page shows (HomeFlow.vue): its steps, when each one runs, and where the camera looks. It is an
// example, but a workflow Loop Now accepts as it stands: forks are not nested, each branch has an agent of its own, a
// branch may loop inside itself, a loop may go back over a whole fork, and a step may stop to ask the person.
// Places are in the scene's own units (a pixel at zoom 1), times in seconds.

export type Cli = 'claude' | 'codex' | 'grok' | 'antigravity'

export interface Run {
  from: number
  to: number
  /** This run found a problem: the work goes back. */
  failed?: boolean
}
export interface Step {
  at: [number, number, number]
  /** Who does it; without an agent the workflow waits for the person here. */
  agent?: string
  cli?: Cli
  runs: Run[]
}

const run = (from: number, to: number, failed?: boolean): Run => ({ from, to, failed })
const by = (agent: string, cli: Cli) => ({ agent, cli })

export const steps = {
  split: { at: [0, 0, 0], ...by('manager', 'claude'), runs: [run(0.6, 1.7)] },
  // Three look into it.
  code: { at: [250, -150, 119], ...by('scout', 'codex'), runs: [run(2.4, 4.1)] },
  options: { at: [250, 0, -102], ...by('research', 'antigravity'), runs: [run(2.4, 4.9)] },
  feedback: { at: [250, 150, 153], ...by('support', 'grok'), runs: [run(2.4, 3.6)] },
  plan: { at: [500, 0, 0], ...by('architect', 'claude'), runs: [run(5.5, 6.6)] },
  pick: { at: [720, 0, 0], runs: [run(7.1, 8.9)] },
  contract: { at: [930, 0, 0], ...by('architect', 'claude'), runs: [run(9.4, 10.4)] },
  // Five build; the first one has to do its part again.
  sync: { at: [1200, -236, -70], ...by('backend', 'codex'), runs: [run(11.2, 13.2), run(15, 15.9)] },
  load: { at: [1480, -236, -70], ...by('load', 'grok'), runs: [run(13.6, 14.4, true), run(16.3, 17)] },
  database: { at: [1200, -118, 70], ...by('data', 'claude'), runs: [run(11.2, 12.9)] },
  upgrade: { at: [1480, -118, 70], ...by('data', 'claude'), runs: [run(13.4, 15)] },
  cursors: { at: [1200, 0, -90], ...by('web', 'antigravity'), runs: [run(11.2, 13.5)] },
  look: { at: [1480, 0, -90], ...by('eyes', 'claude'), runs: [run(14, 15.4)] },
  mobile: { at: [1340, 118, 120], ...by('mobile', 'codex'), runs: [run(11.2, 15.8)] },
  guide: { at: [1200, 236, -60], ...by('docs', 'grok'), runs: [run(11.2, 12.6)] },
  translate: { at: [1480, 236, -60], ...by('docs', 'grok'), runs: [run(13.1, 14.7)] },
  join: { at: [1760, 0, 0], ...by('release', 'codex'), runs: [run(17.7, 18.7), run(24.2, 25)] },
  // Four check, twice: what they find sends the whole part back once.
  together: { at: [2030, -196, 90], ...by('e2e', 'claude'), runs: [run(19.4, 21.2), run(25.7, 26.6)] },
  offline: { at: [2030, -65, -110], ...by('chaos', 'grok'), runs: [run(19.4, 21.8), run(25.7, 26.9)] },
  security: { at: [2030, 65, 100], ...by('security', 'codex'), runs: [run(19.4, 20.8), run(25.7, 26.4)] },
  speed: { at: [2030, 196, -70], ...by('perf', 'antigravity'), runs: [run(19.4, 21.5), run(25.7, 26.7)] },
  verdict: { at: [2300, 0, 0], ...by('reviewer', 'claude'), runs: [run(22.4, 23.3, true), run(27.5, 28.2)] },
  launch: { at: [2510, 0, 0], runs: [run(28.7, 30.2)] },
  ship: { at: [2720, 0, 0], ...by('release', 'codex'), runs: [run(30.7, 31.6)] },
  watch: { at: [2930, 0, 0], ...by('watch', 'claude'), runs: [run(32.1, 33.2)] }
} satisfies Record<string, Step>

export type StepId = keyof typeof steps
export type AskId = 'pick' | 'launch'
export const stepIds = Object.keys(steps) as StepId[]
/** The steps an agent does. */
export const worked = stepIds.filter((id) => 'agent' in steps[id])

/** When each line under the drawing (copy.ts, tasks.captions) takes over. */
export const captionTimes = [0, 2.1, 7, 9.3, 11, 14.4, 17.3, 19.1, 23.2, 28.4, 31.9, 33.6]
/** When the person's answer is given. */
export const answered: Record<AskId, number> = { pick: 8.2, launch: 29.5 }

/** The last step is done; a last wave of light runs through the whole task from WAVE on. */
export const DONE = 33.2
export const WAVE = 33.9
/** The light goes out, and the camera returns to the start. */
export const OUT = 38.2
export const LENGTH = 39.5
/** The one picture for someone who asked for less motion: five branches at work, one of them sent back. */
export const STILL = 14.75

export type StepState = 'next' | 'busy' | 'done' | 'failed'
export function stateOf(id: StepId, time: number): StepState {
  if (time > OUT) return 'next'
  const begun = (steps[id] as Step).runs.filter((r) => time >= r.from).pop()
  return !begun ? 'next' : time < begun.to ? 'busy' : begun.failed ? 'failed' : 'done'
}

// ---------------------------------------------------------------------------------------------------------- the camera

export interface View {
  x: number
  y: number
  zoom: number
  /** Turn around the upright and the level axis, in radians. */
  turn: number
  tilt: number
}

const smooth = (from: number, to: number, value: number) => {
  const t = Math.max(0, Math.min(1, (value - from) / (to - from)))
  return t * t * (3 - 2 * t)
}
const mix = (a: number, b: number, t: number) => a + (b - a) * t

// time, the middle of the view on a wide window and on a narrow one, height, zoom, turn, tilt.
const track: number[][] = [
  [0, 150, 0, 0, 1, 0.34, 0.1],
  [2.4, 260, 235, 0, 1, 0.26, 0.08],
  [4.6, 440, 285, 0, 1, 0.14, 0.06],
  [5.8, 540, 500, 0, 1, 0.1, 0.06],
  [8.6, 740, 725, -16, 1, -0.05, 0.03],
  [11, 1210, 1170, -12, 0.97, 0.2, 0.02],
  [14.6, 1400, 1370, -14, 0.97, -0.08, 0],
  [17.4, 1690, 1730, -18, 0.94, -0.2, 0.02],
  [19.6, 1960, 2010, -22, 0.94, 0.14, 0.03],
  [21.6, 2075, 2060, -22, 0.93, 0.03, 0.035],
  [22.6, 2130, 2260, -22, 0.92, -0.05, 0.04],
  [24.2, 2000, 1830, -20, 0.92, 0.1, 0.04],
  [26.2, 2090, 2040, -22, 0.93, 0.18, 0.05],
  [29.2, 2480, 2500, -22, 1, -0.06, 0.05],
  [32.2, 2760, 2880, 0, 1, -0.26, 0.06],
  [33.4, 2700, 2850, 0, 0.9, -0.2, 0.08],
  [35.6, 1530, 1530, -20, 0, -0.44, 0.26],
  [38.6, 1450, 1450, -20, 0, -0.26, 0.3],
  [LENGTH, 150, 0, 0, 1, 0.34, 0.1]
]

/** Where the camera is at a time, for a drawing of this size in CSS pixels. */
export function viewAt(time: number, width: number, height: number): View {
  const near = Math.max(0.6, Math.min(1.12, height / 640))
  const wide = smooth(620, 1300, width / near)
  // Far away, to show the whole task: a narrow window looks along it instead of across it.
  const turnAway = mix(-0.5, 0, wide)
  const keys = track.map(([t, x, narrow, y, zoom, turn, tilt]) => {
    const far = zoom === 0
    const angle = far ? turn! + turnAway : turn!
    return [t!, mix(narrow!, x!, wide), y!, far ? width / (mix(2700, 3050, wide) * Math.cos(angle + 0.36 * wide)) : near * zoom!, angle, far ? tilt! : tilt!]
  })
  // A smooth curve through the keys (cubic Hermite, the slope at a key from its two neighbours).
  let i = 0
  while (i < keys.length - 2 && time > keys[i + 1]![0]!) i++
  const [a, b, c, d] = [keys[Math.max(0, i - 1)]!, keys[i]!, keys[i + 1]!, keys[Math.min(keys.length - 1, i + 2)]!]
  const span = c[0]! - b[0]!
  const q = Math.max(0, Math.min(1, (time - b[0]!) / span))
  const [q2, q3] = [q * q, q * q * q]
  const [x, y, zoom, turn, tilt] = [1, 2, 3, 4, 5].map((k) => {
    const start = i ? ((c[k]! - a[k]!) / (c[0]! - a[0]!)) * span : 0
    const end = i < keys.length - 2 ? ((d[k]! - b[k]!) / (d[0]! - b[0]!)) * span : 0
    return (2 * q3 - 3 * q2 + 1) * b[k]! + (q3 - 2 * q2 + q) * start + (3 * q2 - 2 * q3) * c[k]! + (q3 - q2) * end
  }) as [number, number, number, number, number]
  return { x, y, zoom, turn, tilt }
}
