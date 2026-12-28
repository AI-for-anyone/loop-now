// Draws the home page's task (flow.ts) as one bundle of threads in 3D. Every thread runs through the whole workflow: at a
// fork it takes one of the branches, so the bundle splits, and at the join it comes back; where work was sent back, some
// threads curl back with it. A thread knows when the work passes each of its points, so the script only moves the time
// and the camera and the shader does the light: dark before the work arrives, gold as it passes, silver after.
//
// Plain WebGL without a library, one buffer that never changes, two passes (a wide, faint one for the glow). The threads
// only add light, so their order does not matter and nothing is sorted.
import { LENGTH, OUT, WAVE, steps, type Step, type StepId, type View } from './flow'

export interface Flow {
  /** Draws the task at a time (seconds) as this view sees it. */
  draw(time: number, view: View): void
  /** Where a step is in the last picture: CSS pixels from the canvas's top left corner, and how large things are there. */
  place(id: StepId): { x: number; y: number; scale: number }
  /** Fits the canvas to its box, with fewer pixels when `sharp` is below 1. */
  resize(sharp?: number): void
  destroy(): void
}

type Vec3 = [number, number, number]
type Curve = [Vec3, Vec3, Vec3, Vec3]
interface Leg {
  curve: Curve
  /** When the work leaves the leg's start and reaches its end. */
  from: number
  to: number
  /** How far the threads spread between the two ends. */
  spread: number
  /** The first (0) or second (1) half of a way back; the two are one curve. */
  half?: 0 | 1
}

const research: StepId[] = ['code', 'options', 'feedback']
const build: StepId[][] = [['sync', 'load'], ['database', 'upgrade'], ['cursors', 'look'], ['mobile'], ['guide', 'translate']]
const checks: StepId[] = ['together', 'offline', 'security', 'speed']

const at = (id: StepId) => steps[id].at as Vec3
const runs = (id: StepId) => (steps[id] as Step).runs

/** The way from one step's run to the next step's run. */
function leg(a: StepId, b: StepId, runA: number, runB: number, spread: number): Leg {
  const [p, q] = [at(a), at(b)]
  const half = (q[0] - p[0]) / 2
  return { curve: [p, [p[0] + half, p[1], p[2]], [q[0] - half, q[1], q[2]], q], from: runs(a)[runA]!.to, to: runs(b)[runB]!.from, spread }
}

/** The way back from a step that found a problem, `rise` above the branches it goes back over. */
function back(a: StepId, b: StepId, rise: number, reach: number, spread: number): Leg[] {
  const [p, q] = [at(a), at(b)]
  const top: Vec3 = [(p[0] + q[0]) / 2, Math.min(p[1], q[1]) - rise, (p[2] + q[2]) / 2 + reach / 2]
  const side = (p[0] - q[0]) / 2 + reach * 0.8
  const [from, to] = [runs(a)[0]!.to, runs(b)[1]!.from]
  const middle = (from + to) / 2
  return [
    { curve: [p, [p[0] + reach, p[1], p[2]], [top[0] + side, top[1], top[2]], top], from, to: middle, spread, half: 0 },
    { curve: [top, [top[0] - side, top[1], top[2]], [q[0] - reach, q[1], q[2]], q], from: middle, to, spread, half: 1 }
  ]
}

/** A number between 0 and 1 that is always the same for the same thread. */
const chance = (i: number) => {
  const v = Math.sin(i * 127.1 + 3.7) * 43758.5453
  return v - Math.floor(v)
}

function route(i: number, order: number, own: number, shade: number): Leg[] {
  const a = research[i % 3]!
  const b = build[i % 5]!
  const c = checks[i % 4]!
  const [first, last] = [b[0]!, b[b.length - 1]!]
  const legs: Leg[] = [
    { curve: [[-1500, 150 * own, 240 * order], [-700, 60 * own, 120 * order], [-200, 0, 0], [0, 0, 0]], from: -1.4, to: 0.6, spread: 34 },
    leg('split', a, 0, 0, 17),
    leg(a, 'plan', 0, 0, 17),
    leg('plan', 'pick', 0, 0, 30),
    leg('pick', 'contract', 0, 0, 30),
    leg('contract', first, 0, 0, 17)
  ]
  if (last !== first) legs.push(leg(first, last, 0, 0, 20))
  if (first === 'sync' && shade < 0.62) legs.push(...back('load', 'sync', 78, 84, 12), leg('sync', 'load', 1, 1, 20), leg('load', 'join', 1, 0, 17))
  else legs.push(leg(last, 'join', runs(last).length - 1, 0, 17))
  legs.push(leg('join', c, 0, 0, 18), leg(c, 'verdict', 0, 0, 18))
  if (i % 9 < 3) legs.push(...back('verdict', 'join', 272, 170, 28), leg('join', c, 1, 1, 18), leg(c, 'verdict', 1, 1, 18))
  const end = at('watch')[0]
  legs.push(leg('verdict', 'launch', 1, 0, 30), leg('launch', 'ship', 0, 0, 30), leg('ship', 'watch', 0, 0, 24), {
    curve: [[end, 0, 0], [end + 200, 0, 0], [end + 700, -70 * own, 120 * order], [end + 1500, -150 * own, 240 * order]],
    from: runs('watch')[0]!.to,
    to: 36,
    spread: 34
  })
  return legs
}

const on = (curve: Curve, t: number): Vec3 => {
  const u = 1 - t
  const [a, b, c, d] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t]
  return [0, 1, 2].map((k) => a * curve[0][k]! + b * curve[1][k]! + c * curve[2][k]! + d * curve[3][k]!) as Vec3
}

/** Numbers per corner: place, direction, side, time, length so far, shade. */
const CORNER = 10

/** All threads as one triangle strip; between two threads it runs along triangles without an area. */
function weave(threads: number): Float32Array {
  const strip: number[] = []
  for (let i = 0; i < threads; i++) {
    const order = (i / (threads - 1)) * 2 - 1
    const shade = chance(i)
    const own = chance(i + 500) * 2 - 1
    const points: number[][] = []
    let length = 0
    route(i, order, own, shade).forEach(({ curve, from, to, spread, half }, n) => {
      const pieces = Math.max(14, Math.round(Math.hypot(curve[3][0] - curve[0][0], curve[3][1] - curve[0][1]) / (half === undefined ? 13 : 5)))
      for (let s = n ? 1 : 0; s <= pieces; s++) {
        const t = s / pieces
        const p = on(curve, t)
        const [e, f] = [on(curve, Math.min(1, t + 0.01)), on(curve, Math.max(0, t - 0.01))]
        const [dx, dy] = [e[0] - f[0], e[1] - f[1]]
        const d = Math.hypot(dx, dy) || 1
        // The threads meet at the steps, and spread and turn round each other on the way.
        const way = half === undefined ? t : (half + t) / 2
        const open = Math.sin(Math.PI * way) ** 0.8 + 0.09
        const turn = order * 1.2 + way * Math.PI * (half !== undefined || n % 2 ? 1.1 : -1.1) + own * 0.35
        const off = own * spread * open
        const x = p[0] - (dy / d) * off * Math.cos(turn)
        const y = p[1] + (dx / d) * off * Math.cos(turn) + order * spread * 0.42 * open
        const z = p[2] + off * Math.sin(turn) * 1.5
        // Each thread keeps its own pace, so the light arrives as a brush, not as an edge.
        const pace = half === undefined ? (t * t * (3 - 2 * t) * 0.5 + t * 0.5) ** (0.72 + shade * 0.75) : t
        const before = points[points.length - 1]
        if (before) length += Math.hypot(x - before[0]!, y - before[1]!)
        points.push([x, y, z, from + (to - from) * pace, length])
      }
    })
    const corner = (j: number, side: number) => {
      const p = points[j]!
      const [a, b] = [points[Math.max(0, j - 1)]!, points[Math.min(points.length - 1, j + 1)]!]
      strip.push(p[0]!, p[1]!, p[2]!, b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!, side, p[3]!, p[4]!, shade)
    }
    corner(0, -1)
    points.forEach((_, j) => (corner(j, -1), corner(j, 1)))
    corner(points.length - 1, 1)
  }
  return new Float32Array(strip)
}

/** Distance of the eye, in CSS pixels. */
const EYE = 1500

const vertexShader = `
attribute vec3 point;
attribute vec3 along;
attribute vec4 more;
uniform vec2 size;
uniform vec3 view;
uniform vec4 turn;
uniform float wide;
varying float side, passed, far, shade, near, place;
vec3 seen(vec3 p) {
  p.xy -= view.xy;
  p = vec3(p.x * turn.x + p.z * turn.y, p.y, p.z * turn.x - p.x * turn.y);
  p = vec3(p.x, p.y * turn.z - p.z * turn.w, p.y * turn.w + p.z * turn.z);
  float k = ${EYE}. / (${EYE}. - p.z * view.z);
  return vec3(p.xy * view.z * k, k);
}
void main() {
  vec3 a = seen(point);
  vec2 way = seen(point + along * 0.5).xy - a.xy;
  way = length(way) > 1e-4 ? normalize(way) : vec2(1.0, 0.0);
  vec2 p = a.xy + vec2(-way.y, way.x) * more.x * wide * 0.5 * mix(0.75, 1.35, smoothstep(0.85, 1.2, a.z));
  gl_Position = vec4(p.x / size.x * 2.0, -p.y / size.y * 2.0, 0.0, 1.0);
  side = more.x; passed = more.y; far = more.z; shade = more.w; near = a.z; place = point.x;
}`

const fragmentShader = `
precision highp float;
varying float side, passed, far, shade, near, place;
uniform float time, glow, lit;
void main() {
  float age = time - passed;
  float done = smoothstep(0.0, 0.05, age) * lit;
  float front = done * exp(-max(age, 0.0) * 1.9);
  // The last wave runs through the whole task, from its start to its end.
  float w = (place - (time - ${WAVE.toFixed(1)}) * 1150.0 + shade * 260.0) / 330.0;
  front = max(front, (w < 0.0 ? exp(w * 1.1) : exp(-w * w * 14.0)) * step(${(WAVE - 0.5).toFixed(1)}, time) * lit * 0.78);
  float spark = pow(max(0.0, sin(far * 0.0125 - time * 3.4 + shade * 40.0)), 26.0) * done;
  vec3 gold = vec3(1.0, 0.76, 0.30), hot = vec3(1.0, 0.93, 0.74);
  if (glow > 0.5) {
    gl_FragColor = vec4(gold * exp(-side * side * 5.0) * (front * 0.105 + spark * 0.012), 1.0);
    return;
  }
  vec3 silver = mix(vec3(0.50, 0.56, 0.66), vec3(0.93, 0.95, 1.0), shade);
  vec3 c = vec3(0.06, 0.069, 0.084) * (1.0 - done) + silver * done * (0.12 + 0.26 * shade * shade) * mix(0.55, 1.25, smoothstep(0.8, 1.18, near));
  c += mix(gold, hot, exp(-max(age, 0.0) * 9.0)) * front * 0.9 + mix(silver, hot, 0.5) * spark * 0.5;
  gl_FragColor = vec4(c * (1.0 - smoothstep(0.35, 1.0, abs(side))), 1.0);
}`

/** The task on a canvas; null when the browser has no (or only a slow, software) WebGL. */
export function createFlow(canvas: HTMLCanvasElement, options: { threads: number; onLost: () => void }): Flow | null {
  const gl = canvas.getContext('webgl', { alpha: false, antialias: false, powerPreference: 'high-performance', failIfMajorPerformanceCaveat: true })
  if (!gl) return null
  const program = gl.createProgram()!
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertexShader],
    [gl.FRAGMENT_SHADER, fragmentShader]
  ] as const) {
    const shader = gl.createShader(type)!
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null
  gl.useProgram(program)

  const strip = weave(options.threads)
  const corners = strip.length / CORNER
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
  gl.bufferData(gl.ARRAY_BUFFER, strip, gl.STATIC_DRAW)
  for (const [name, count, start] of [
    ['point', 3, 0],
    ['along', 3, 3],
    ['more', 4, 6]
  ] as const) {
    const place = gl.getAttribLocation(program, name)
    gl.enableVertexAttribArray(place)
    gl.vertexAttribPointer(place, count, gl.FLOAT, false, CORNER * 4, start * 4)
  }
  const uniform = Object.fromEntries(['size', 'view', 'turn', 'wide', 'time', 'glow', 'lit'].map((name) => [name, gl.getUniformLocation(program, name)]))
  gl.enable(gl.BLEND)
  gl.blendFunc(gl.ONE, gl.ONE)
  gl.clearColor(8 / 255, 9 / 255, 11 / 255, 1) // --bg in home.css

  let width = 1
  let height = 1
  let seen: View = { x: 0, y: 0, zoom: 1, turn: 0, tilt: 0 }
  const lost = (event: Event) => {
    event.preventDefault()
    options.onLost()
  }
  canvas.addEventListener('webglcontextlost', lost)

  return {
    resize(sharp = 1) {
      width = canvas.clientWidth || 1
      height = canvas.clientHeight || 1
      const pixels = Math.min(window.devicePixelRatio || 1, 2) * sharp
      canvas.width = Math.round(width * pixels)
      canvas.height = Math.round(height * pixels)
      gl.viewport(0, 0, canvas.width, canvas.height)
    },
    draw(time, view) {
      seen = view
      gl.clear(gl.COLOR_BUFFER_BIT)
      gl.uniform2f(uniform.size!, width, height)
      gl.uniform3f(uniform.view!, view.x, view.y, view.zoom)
      gl.uniform4f(uniform.turn!, Math.cos(view.turn), Math.sin(view.turn), Math.cos(view.tilt), Math.sin(view.tilt))
      gl.uniform1f(uniform.time!, time)
      gl.uniform1f(uniform.lit!, Math.max(0, Math.min(1, 1 - (time - OUT) / (LENGTH - OUT - 0.3))))
      for (const [glow, wide] of [
        [1, 30],
        [0, 1.7]
      ] as const) {
        gl.uniform1f(uniform.glow!, glow)
        gl.uniform1f(uniform.wide!, wide)
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, corners)
      }
    },
    // The same sum as in the vertex shader.
    place(id) {
      const p = at(id)
      const [x, y] = [p[0] - seen.x, p[1] - seen.y]
      const [c, s, d, e] = [Math.cos(seen.turn), Math.sin(seen.turn), Math.cos(seen.tilt), Math.sin(seen.tilt)]
      const deep = p[2] * c - x * s
      const scale = (seen.zoom * EYE) / (EYE - (y * e + deep * d) * seen.zoom)
      return { x: width / 2 + (x * c + p[2] * s) * scale, y: height / 2 + (y * d - deep * e) * scale, scale }
    },
    destroy() {
      canvas.removeEventListener('webglcontextlost', lost)
      gl.getExtension('WEBGL_lose_context')?.loseContext()
    }
  }
}
