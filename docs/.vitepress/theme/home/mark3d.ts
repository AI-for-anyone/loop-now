// The Loop Now mark in 3D for the home page: the silver loop, machined in five parts (one for each coding agent the
// page names), and the gold block in its open corner. Plain WebGL without a library, so the whole scene is a few
// kilobytes and loads after the text. The shapes are the logo's own (docs/public/favicon.svg, a 64-unit square).
//
// The page drives it with `state`: how far the parts stand apart, where the mark sits and how it is turned. Everything
// eases towards that state, so a scroll never makes it jump. It draws only while it is on screen and the tab is visible.

export interface MarkState {
  /** 0: the five parts are one loop. 1: they stand apart. */
  apart: number
  /** Where the centre of the mark sits, as a share of the canvas from its middle (-1 left/bottom, 1 right/top). */
  x: number
  y: number
  /** Height of the mark as a share of the canvas height. */
  size: number
  /** Turn around the vertical and the horizontal axis, in radians. */
  turn: number
  tilt: number
}

export interface MarkOptions {
  state: MarkState
  /** Start with the parts scattered and let them come together. */
  assemble?: boolean
  /** Draw only when still() is called (the person asked for less motion). */
  still?: boolean
  /** Called on every frame with each part's place on the canvas (CSS pixels), for labels. */
  onParts?: (parts: { x: number; y: number }[], apart: number) => void
  /** The browser took the drawing context away (it does so to save memory): the canvas stays empty from here on. */
  onLost?: () => void
}

export interface Mark {
  set(state: Partial<MarkState>): void
  /** The pointer's place over the page, -1..1 on both axes. */
  point(x: number, y: number): void
  /** Draws one frame at rest, now. */
  still(): void
  destroy(): void
}

export const PARTS = 5

type Vec3 = [number, number, number]
type Mat4 = Float32Array

// ---------------------------------------------------------------------------------------------------------- shapes

const UNIT = 1 / 17 // logo units to scene units: the loop is 2 units wide
const HALF = 5 // half the width of the bar
const DEPTH = 5.4 // half its depth
const BEVEL = 0.85
const RADIUS = 7.5 // of the centre line in the corners

interface Station {
  p: [number, number]
  /** Direction of the path. */
  t: [number, number]
}

// The centre line of the loop, from the cut at the top to the cut on the right, with x to the right and y up.
const straights = [9.5, 9, 9, 7.5]
const arc = (Math.PI / 2) * RADIUS
const total = straights.reduce((a, b) => a + b, 0) + 3 * arc
// Where the loop is cut into its parts: only on straight runs, so every cut is square. Two short blocks, three elbows.
const cuts = [0, 8.5, 9.5 + arc + 4.5, 18.5 + 2 * arc + 4.5, total - 6.5, total]

function station(at: number): Station {
  // Start of each straight and its direction; every corner turns left (counter-clockwise).
  let x = 5
  let y = 12
  let angle = Math.PI
  let left = at
  for (let i = 0; i < straights.length; i++) {
    const run = straights[i]!
    const dx = Math.cos(angle)
    const dy = Math.sin(angle)
    if (left <= run || i === straights.length - 1) return { p: [x + dx * left, y + dy * left], t: [dx, dy] }
    left -= run
    x += dx * run
    y += dy * run
    const cx = x - dy * RADIUS
    const cy = y + dx * RADIUS
    if (left <= arc) {
      const a = angle + left / RADIUS
      return { p: [cx + Math.sin(a) * RADIUS, cy - Math.cos(a) * RADIUS], t: [Math.cos(a), Math.sin(a)] }
    }
    left -= arc
    angle += Math.PI / 2
    x = cx + Math.sin(angle) * RADIUS
    y = cy - Math.cos(angle) * RADIUS
  }
  return { p: [x, y], t: [Math.cos(angle), Math.sin(angle)] }
}

// The outline of the bar's cross-section pulled in by `inset`: [across, depth, normal across, normal depth].
function outline(inset: number): [number, number, number, number][] {
  const points: [number, number, number, number][] = []
  const steps = 5
  const r = BEVEL - inset
  for (let corner = 0; corner < 4; corner++) {
    const sx = corner === 0 || corner === 3 ? 1 : -1
    const sy = corner < 2 ? 1 : -1
    for (let i = 0; i <= steps; i++) {
      const a = (corner + i / steps) * (Math.PI / 2)
      const c = Math.cos(a)
      const s = Math.sin(a)
      points.push([sx * (HALF - BEVEL) + c * r, sy * (DEPTH - BEVEL) + s * r, c, s])
    }
  }
  return points
}

interface Mesh {
  /** position, normal, then the place along and across the bar (for the brushed finish): 8 floats per vertex. */
  vertices: number[]
  indices: number[]
  pivot: Vec3
}

function bar(from: number, to: number): Mesh {
  const vertices: number[] = []
  const indices: number[] = []
  const across = outline(0).length
  let rings = 0
  const ring = (at: number, inset: number, lean: number) => {
    const { p, t } = station(at)
    const side: [number, number] = [-t[1], t[0]]
    const flat = Math.sqrt(1 - lean * lean)
    for (const [u, v, nu, nv] of outline(inset)) {
      vertices.push((p[0] + side[0] * u) * UNIT, (p[1] + side[1] * u) * UNIT, v * UNIT)
      vertices.push(side[0] * nu * flat + t[0] * lean, side[1] * nu * flat + t[1] * lean, nv * flat, at, u)
    }
    rings++
  }
  const round = 5
  for (let i = 0; i <= round; i++) {
    const a = (1 - i / round) * (Math.PI / 2)
    ring(from + BEVEL * (1 - Math.sin(a)), BEVEL * (1 - Math.cos(a)) * 0.98, -Math.sin(a))
  }
  const inner = Math.max(2, Math.round((to - from) / 0.9))
  for (let i = 1; i < inner; i++) ring(from + BEVEL + ((to - from - 2 * BEVEL) * i) / inner, 0, 0)
  for (let i = 0; i <= round; i++) {
    const a = (i / round) * (Math.PI / 2)
    ring(to - BEVEL * (1 - Math.sin(a)), BEVEL * (1 - Math.cos(a)) * 0.98, Math.sin(a))
  }
  for (let r = 0; r < rings - 1; r++) {
    for (let i = 0; i < across; i++) {
      const a = r * across + i
      const b = r * across + ((i + 1) % across)
      indices.push(a, b, a + across, b, b + across, a + across)
    }
  }
  // The flat ends.
  for (const [at, first, sign] of [
    [from, 0, -1],
    [to, (rings - 1) * across, 1]
  ] as const) {
    const { p, t } = station(at)
    const centre = vertices.length / 8
    vertices.push(p[0] * UNIT, p[1] * UNIT, 0, t[0] * sign, t[1] * sign, 0, at, 0)
    for (let i = 0; i < across; i++) {
      const next = (i + 1) % across
      if (sign < 0) indices.push(centre, first + next, first + i)
      else indices.push(centre, first + i, first + next)
    }
  }
  const middle = station((from + to) / 2).p
  return { vertices, indices, pivot: [middle[0] * UNIT, middle[1] * UNIT, 0] }
}

const BLOCK: Vec3 = [13 * UNIT, 13 * UNIT, 0]
const BLOCK_HALF = 5

function block(): Mesh {
  const vertices: number[] = []
  const indices: number[] = []
  const round = 2.1
  const core = BLOCK_HALF - round
  // More lines near the edges, where the surface bends.
  const line: number[] = []
  for (let i = 0; i <= 6; i++) line.push(-BLOCK_HALF + (i / 6) * round)
  for (let i = 0; i <= 6; i++) line.push(core + (i / 6) * round)
  const n = line.length
  for (let axis = 0; axis < 3; axis++) {
    for (const sign of [-1, 1]) {
      const start = vertices.length / 8
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
          const q: Vec3 = [0, 0, 0]
          q[axis] = sign * BLOCK_HALF
          q[(axis + 1) % 3] = line[i]!
          q[(axis + 2) % 3] = line[j]!
          const c = q.map((v) => Math.max(-core, Math.min(core, v))) as Vec3
          const d: Vec3 = [q[0] - c[0], q[1] - c[1], q[2] - c[2]]
          const l = Math.hypot(...d) || 1
          for (let k = 0; k < 3; k++) vertices.push((c[k]! + (d[k]! / l) * round) * UNIT + BLOCK[k]!)
          vertices.push(d[0] / l, d[1] / l, d[2] / l, line[i]!, line[j]!)
        }
      }
      for (let i = 0; i < n - 1; i++) {
        for (let j = 0; j < n - 1; j++) {
          const a = start + i * n + j
          if (sign > 0) indices.push(a, a + n, a + 1, a + 1, a + n, a + n + 1)
          else indices.push(a, a + 1, a + n, a + 1, a + n + 1, a + n)
        }
      }
    }
  }
  return { vertices, indices, pivot: BLOCK }
}

// --------------------------------------------------------------------------------------------------------- shaders

const vertexShader = `
attribute vec3 p;attribute vec3 n;attribute vec2 g;
uniform mat4 world;uniform mat4 view;
varying vec3 vp;varying vec3 vn;varying vec2 vg;varying vec3 vo;
void main(){vec4 w=world*vec4(p,1.);vp=w.xyz;vn=mat3(world)*n;vg=g;vo=n;gl_Position=view*w;}`

// A dark photo studio: one large soft light above, a strip on each side and a low line of light in front. The metal is
// what that room looks like in a mirror, brushed along the bar; the gold block shows in the silver beside it.
const fragmentShader = `
precision highp float;
varying vec3 vp;varying vec3 vn;varying vec2 vg;varying vec3 vo;
uniform vec3 eye;uniform vec3 gold;uniform float metal;uniform float near;uniform float fade;uniform float fine;
float box(vec3 r,vec3 d,vec3 u,vec2 size,float soft){
  float f=dot(r,d);if(f<.02)return 0.;
  vec3 s=normalize(cross(u,d));vec3 t=cross(d,s);
  vec2 q=abs(vec2(dot(r,s),dot(r,t))/f)-size;
  return smoothstep(soft,-soft,q.x)*smoothstep(soft,-soft,q.y);}
vec3 room(vec3 r,float b){
  vec3 c=mix(vec3(.012,.013,.017),vec3(.075,.082,.1),smoothstep(-.5,1.,r.y));
  c+=vec3(1.,.985,.96)*2.7*box(r,normalize(vec3(-.45,.95,.55)),vec3(0.,0.,1.),vec2(.62,.42),.1+b);
  c+=vec3(.78,.87,1.)*2.*box(r,normalize(vec3(1.,.12,.35)),vec3(0.,1.,0.),vec2(.13,.95),.05+b);
  c+=vec3(.93,.96,1.)*.92*box(r,normalize(vec3(-1.,.12,.42)),vec3(0.,1.,0.),vec2(.34,1.1),.3+b);
  c+=vec3(1.)*1.1*box(r,normalize(vec3(-1.,.05,-.12)),vec3(0.,1.,0.),vec2(.07,.9),.04+b);
  c+=vec3(.82,.88,1.)*.62*box(r,normalize(vec3(.3,-.02,1.)),vec3(0.,1.,0.),vec2(1.,.3),.34+b);
  c+=vec3(.5,.6,.8)*.35*smoothstep(-.55,-1.,r.y);
  return c;}
float h1(float x){return fract(sin(x*127.1)*43758.5453);}
float grain(float x){float i=floor(x);float f=fract(x);return mix(h1(i),h1(i+1.),f*f*(3.-2.*f));}
void main(){
  vec3 n=normalize(vn);vec3 v=normalize(eye-vp);
  float flat_=smoothstep(.9,1.,max(abs(vo.z),max(abs(vo.x),abs(vo.y))));
  float brush=(grain(vg.y*4.5)-.5)*fine+(grain(vg.y*11.+3.)-.5)*max(fine*1.6-.6,0.);
  vec3 k=normalize(n+vec3(brush,brush*.6,brush*.3)*(metal<.5?.017:.006)*flat_);
  vec3 r=reflect(-v,k);
  float facing=clamp(dot(k,v),0.,1.);
  float fresnel=pow(1.-facing,5.);
  vec3 base=metal<.5?vec3(.86,.885,.93):vec3(1.,.63,.19);
  vec3 light=room(r,.05)*.72+room(normalize(r+k*.55),.42)*.5;
  if(metal>.5)light=dot(light,vec3(.3,.55,.15))*vec3(1.12,1.02,.9);
  vec3 c=light*mix(base,vec3(1.),fresnel*.8);
  if(metal<.5){
    vec3 to=gold-vp;float along=dot(to,r);
    float miss=length(vp+r*max(along,0.)-gold);
    float seen=smoothstep(.36,.2,miss)*step(0.,along);
    c=mix(c,vec3(1.,.66,.2)*(.5+.5*facing),seen*.85);
    float d=length(to);
    c+=vec3(1.,.62,.18)*max(dot(n,to/d),0.)*.075/(d*d+.12)*near;
  }else{c+=vec3(1.,.62,.2)*.055;}
  c=c*(2.51*c+.03)/(c*(2.43*c+.59)+.14);
  c=pow(clamp(c,0.,1.),vec3(1./2.2));
  gl_FragColor=vec4(c*fade,fade);}`

// ------------------------------------------------------------------------------------------------------------ maths

function multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Float32Array(16)
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let sum = 0
      for (let k = 0; k < 4; k++) sum += a[k * 4 + r]! * b[c * 4 + k]!
      out[c * 4 + r] = sum
    }
  }
  return out
}

const move = (x: number, y: number, z: number): Mat4 => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1])

function rotate(x: number, y: number, z: number): Mat4 {
  const [cx, sx, cy, sy, cz, sz] = [Math.cos(x), Math.sin(x), Math.cos(y), Math.sin(y), Math.cos(z), Math.sin(z)]
  const rx = new Float32Array([1, 0, 0, 0, 0, cx, sx, 0, 0, -sx, cx, 0, 0, 0, 0, 1])
  const ry = new Float32Array([cy, 0, -sy, 0, 0, 1, 0, 0, sy, 0, cy, 0, 0, 0, 0, 1])
  const rz = new Float32Array([cz, sz, 0, 0, -sz, cz, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])
  return multiply(rx, multiply(ry, rz))
}

const smooth = (t: number) => {
  const x = Math.max(0, Math.min(1, t))
  return x * x * (3 - 2 * x)
}
// Past the goal by a little, then back: a part that clicks into place.
const settle = (t: number) => {
  const x = Math.max(0, Math.min(1, t)) - 1
  return 1 + x * x * (2.1 * x + 1.1)
}

// ----------------------------------------------------------------------------------------------------------- scene

const EYE = 7.2
const LENS = 2 * Math.tan(((26 / 180) * Math.PI) / 2) * EYE // height of the picture at the mark's distance

/** Draws the mark on a canvas; null when the browser has no (or only a slow, software) WebGL. */
export function createMark(canvas: HTMLCanvasElement, options: MarkOptions): Mark | null {
  const attributes: WebGLContextAttributes = {
    alpha: true,
    antialias: true,
    powerPreference: 'high-performance',
    failIfMajorPerformanceCaveat: true
  }
  const gl = canvas.getContext('webgl', attributes)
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

  // Everything goes into one pair of buffers; each part draws its own range.
  const seam = 0.07
  const meshes = [...Array.from({ length: PARTS }, (_, i) => bar(cuts[i]! + (i ? seam : 0), cuts[i + 1]! - (i < PARTS - 1 ? seam : 0))), block()]
  const vertices: number[] = []
  const indices: number[] = []
  const ranges = meshes.map((mesh) => {
    const first = vertices.length / 8
    const start = indices.length
    for (const value of mesh.vertices) vertices.push(value)
    for (const index of mesh.indices) indices.push(index + first)
    return { start, count: mesh.indices.length }
  })
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(vertices), gl.STATIC_DRAW)
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer())
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(indices), gl.STATIC_DRAW)
  for (const [name, size, offset] of [
    ['p', 3, 0],
    ['n', 3, 12],
    ['g', 2, 24]
  ] as const) {
    const place = gl.getAttribLocation(program, name)
    gl.enableVertexAttribArray(place)
    gl.vertexAttribPointer(place, size, gl.FLOAT, false, 32, offset)
  }
  const uniform = Object.fromEntries(
    ['world', 'view', 'eye', 'gold', 'metal', 'near', 'fade', 'fine'].map((name) => [name, gl.getUniformLocation(program, name)])
  )
  gl.enable(gl.DEPTH_TEST)
  gl.enable(gl.CULL_FACE)
  gl.clearColor(0, 0, 0, 0)
  gl.uniform3f(uniform.eye!, 0, 0, EYE)

  const goal: MarkState = { ...options.state }
  const now: MarkState = { ...options.state }
  const pointer = { x: 0, y: 0, nowX: 0, nowY: 0 }
  let sharp = Math.min(window.devicePixelRatio || 1, 2)
  let width = 0
  let height = 0
  let born = 0
  let last = 0
  let frame = 0
  let onScreen = true
  let slow = 0
  let gone = false

  function resize() {
    width = canvas.clientWidth
    height = canvas.clientHeight
    canvas.width = Math.max(1, Math.round(width * sharp))
    canvas.height = Math.max(1, Math.round(height * sharp))
    gl!.viewport(0, 0, canvas.width, canvas.height)
  }

  // Where each part starts: away from the loop, turned, a different way for every part. Never far to the left, where the
  // headline is.
  const scatter = Array.from({ length: PARTS + 1 }, (_, i) => {
    const a = i * 2.4 + 0.6
    return { move: [Math.cos(a) * 1.5 + 0.9, Math.sin(a) * 1.7, 1.6 - (i % 3) * 1.4] as Vec3, turn: [1.9 - i * 0.7, 2.4 - i * 0.9, i * 0.8 - 1.2] as Vec3 }
  })

  function draw(time: number, intro: number) {
    const aspect = width / Math.max(1, height)
    const scale = (now.size * LENS) / 2
    const swing = intro >= 9 ? 0 : Math.sin(time * 0.42) * 0.16
    const lift = intro >= 9 ? 0 : Math.sin(time * 0.7) * 0.02
    const turn = now.turn + swing + pointer.nowX * 0.32
    const tilt = now.tilt - pointer.nowY * 0.2

    // The camera looks straight at the mark; its place on the canvas is a shift of the picture, so it never skews.
    const f = 1 / Math.tan(((26 / 180) * Math.PI) / 2)
    const [zNear, zFar] = [1, 30]
    const lens = new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, -now.x, -now.y, (zFar + zNear) / (zNear - zFar), -1, 0, 0, (2 * zFar * zNear) / (zNear - zFar), 0])
    const view = multiply(lens, move(0, 0, -EYE))
    const all = multiply(
      multiply(move(0, lift, 0), rotate(tilt, turn, 0)),
      new Float32Array([scale, 0, 0, 0, 0, scale, 0, 0, 0, 0, scale, 0, 0, 0, 0, 1])
    )

    gl!.clear(gl!.COLOR_BUFFER_BIT | gl!.DEPTH_BUFFER_BIT)
    gl!.uniformMatrix4fv(uniform.view!, false, view)
    const parts: { x: number; y: number }[] = []
    const worlds = meshes.map((mesh, i) => {
      const [px, py] = mesh.pivot
      const reach = Math.hypot(px, py) || 1
      const isBlock = i === PARTS
      const open = smooth(now.apart)
      // Apart: outwards from the middle, each a little nearer or further, turning a little on its own.
      const out = open * (isBlock ? 0.5 : 0.62)
      const own = isBlock ? time * 0.5 * open : Math.sin(time * 0.6 + i * 1.7) * 0.12 * open
      const wait = intro - 0.12 - (isBlock ? 0.78 : i * 0.11)
      const come = isBlock ? settle(wait / 0.75) : settle(wait / 1.05)
      const from = 1 - come
      const s = scatter[i]!
      const place = move(
        px + (px / reach) * out + (isBlock ? 0 : s.move[0] * from),
        py + (py / reach) * out + (isBlock ? 1.5 * from : s.move[1] * from),
        open * (isBlock ? 0.35 : Math.sin(i * 2.1) * 0.34) + (isBlock ? 1.6 * from : s.move[2] * from)
      )
      const spin = rotate(own * 0.8 + s.turn[0] * from, own + open * (isBlock ? 0.4 : (i - 2) * 0.1) + s.turn[1] * from, s.turn[2] * from)
      return multiply(all, multiply(place, multiply(spin, move(-px, -py, 0))))
    })
    const at = (m: Mat4, p: Vec3): Vec3 => [0, 1, 2].map((r) => m[r]! * p[0] + m[4 + r]! * p[1] + m[8 + r]! * p[2] + m[12 + r]!) as Vec3
    gl!.uniform3fv(uniform.gold!, at(worlds[PARTS]!, BLOCK))
    gl!.uniform1f(uniform.fade!, smooth(intro / 0.5))
    // The finish fades out before its lines get finer than a pixel.
    gl!.uniform1f(uniform.fine!, Math.max(0, Math.min(1, (now.size * height * sharp) / 700 - 0.25)))
    gl!.uniform1f(uniform.near!, 1 + 0.35 * Math.sin(time * 1.6))
    worlds.forEach((world, i) => {
      gl!.uniformMatrix4fv(uniform.world!, false, world)
      gl!.uniform1f(uniform.metal!, i === PARTS ? 1 : 0)
      gl!.drawElements(gl!.TRIANGLES, ranges[i]!.count, gl!.UNSIGNED_SHORT, ranges[i]!.start * 2)
      if (i < PARTS && options.onParts) {
        const c = at(world, meshes[i]!.pivot)
        const depth = EYE - c[2]
        parts.push({ x: ((((f / aspect) * c[0]) / depth + now.x) * 0.5 + 0.5) * width, y: (0.5 - ((f * c[1]) / depth + now.y) * 0.5) * height })
      }
    })
    options.onParts?.(parts, now.apart)
  }

  function tick(ms: number) {
    frame = 0
    if (gone) return
    const time = ms / 1000
    if (!born) born = options.assemble ? time : time - 8
    const passed = last ? Math.min(0.1, time - last) : 1 / 60
    // A device that cannot keep up gets fewer pixels rather than fewer frames.
    if (last && time - born > 1.2) {
      slow = passed > 1 / 40 ? slow + 1 : Math.max(0, slow - 0.5)
      if (slow > 24 && sharp > 0.8) {
        sharp *= 0.75
        slow = 0
        resize()
      }
    }
    last = time
    const ease = 1 - Math.exp(-passed * 7)
    for (const key of Object.keys(goal) as (keyof MarkState)[]) now[key] += (goal[key] - now[key]) * ease
    pointer.nowX += (pointer.x - pointer.nowX) * ease * 0.6
    pointer.nowY += (pointer.y - pointer.nowY) * ease * 0.6
    draw(time - born, Math.min(8, time - born))
    run()
  }
  function run() {
    if (!frame && !gone && onScreen && !document.hidden) frame = requestAnimationFrame(tick)
  }
  function rest() {
    if (frame) cancelAnimationFrame(frame)
    frame = 0
    last = 0
  }

  const seen = new IntersectionObserver((entries) => {
    onScreen = entries[entries.length - 1]!.isIntersecting
    if (onScreen) run()
    else rest()
  })
  const sized = new ResizeObserver(() => {
    resize()
    if (!frame) draw(0, 9)
  })
  const visible = () => (document.hidden ? rest() : run())
  const lost = (event: Event) => {
    event.preventDefault()
    destroy()
    options.onLost?.()
  }
  let moving = false
  function start() {
    if (moving) return
    moving = true
    seen.observe(canvas)
    document.addEventListener('visibilitychange', visible)
  }
  function destroy() {
    gone = true
    rest()
    seen.disconnect()
    sized.disconnect()
    document.removeEventListener('visibilitychange', visible)
    canvas.removeEventListener('webglcontextlost', lost)
  }
  canvas.addEventListener('webglcontextlost', lost)
  resize()
  sized.observe(canvas)
  return {
    set(state) {
      Object.assign(goal, state)
      if (options.still) return
      start()
      run()
    },
    point(x, y) {
      pointer.x = x
      pointer.y = y
    },
    still() {
      Object.assign(now, goal)
      resize()
      draw(0, 9)
    },
    destroy
  }
}
