import type { ComponentType, SVGAttributes } from 'react'
import type { AgentKind } from '@/lib/avatar'
import { BEAK, CREAM, GOLD, HORN, INK, PETAL } from './colors'
import type { AgentMood } from './mood'
import { Cheeks, Eyes, MoodMark, Smile } from './parts'

// The 16 characters, drawn in a box of 48 x 48. Each kind has an outline of its own: at 20 px that is what tells two Agents apart.

type Paint = Pick<SVGAttributes<SVGElement>, 'fill' | 'stroke' | 'strokeWidth' | 'strokeLinecap' | 'strokeLinejoin'>

interface Face {
  // The body: filled, and stroked with the same paint so that its corners are round.
  body: Paint
  // The insides of ears.
  shade: string
  mood: AgentMood
}

// One paint for the area and its edge.
const solid = (color: string, strokeWidth: number): Paint => ({ fill: color, stroke: color, strokeWidth, strokeLinejoin: 'round' })
// Parts of the body that are one thick line: arms and antennae.
const limb = ({ stroke }: Paint, strokeWidth: number): Paint => ({ fill: 'none', stroke, strokeWidth, strokeLinecap: 'round', strokeLinejoin: 'round' })
const ink = (strokeWidth: number): Paint => ({ fill: 'none', stroke: INK, strokeWidth, strokeLinecap: 'round' })

const Ghost = ({ body, mood }: Face) => (
  <>
    <path {...body} d="M9 40V22a15 15 0 0 1 30 0v18l-5-3.6-5 3.6-5-3.6-5 3.6-5-3.6z" />
    <Eyes xs={[18, 30]} y={22} r={5.2} mood={mood} />
    <Smile x={24} y={30} width={6} mood={mood} />
  </>
)

const Cat = ({ body, shade, mood }: Face) => (
  <>
    <path {...body} d="M9.5 8.5 18 15h12l8.5-6.5V28c0 8-6 12.5-14.5 12.5S9.5 36 9.5 28z" />
    <path d="M12 14.5v5l4-2.2zM36 14.5v5l-4-2.2z" fill={shade} />
    <Eyes xs={[17.5, 30.5]} y={26} r={5} mood={mood} />
    <path d="M22.3 32h3.4L24 34z" fill={INK} />
  </>
)

const Bear = ({ body, shade, mood }: Face) => (
  <>
    <circle {...body} cx="12.5" cy="13.5" r="5" />
    <circle {...body} cx="35.5" cy="13.5" r="5" />
    <circle cx="12.5" cy="13.5" r="2.8" fill={shade} />
    <circle cx="35.5" cy="13.5" r="2.8" fill={shade} />
    <ellipse {...body} cx="24" cy="27" rx="16" ry="14" />
    <ellipse cx="24" cy="33" rx="7.5" ry="5.5" fill={CREAM} />
    <Eyes xs={[17, 31]} y={24} r={3} mood={mood} dots />
    <ellipse cx="24" cy="31" rx="2.8" ry="2" fill={INK} />
  </>
)

const Frog = ({ body, mood }: Face) => (
  <>
    <circle {...body} cx="13.5" cy="15.5" r="7" />
    <circle {...body} cx="34.5" cy="15.5" r="7" />
    <ellipse {...body} cx="24" cy="29" rx="18" ry="11.5" />
    <Eyes xs={[13.5, 34.5]} y={15.5} r={5.6} mood={mood} />
    <path {...ink(2.3)} d="M13 29q11 8 22 0" />
    <Cheeks xs={[10.5, 37.5]} y={30} />
  </>
)

const Bunny = ({ body, shade, mood }: Face) => (
  <>
    <rect {...body} x="12.5" y="3.5" width="7.5" height="21" rx="3.7" transform="rotate(-9 16 14)" />
    <rect {...body} x="28" y="3.5" width="7.5" height="21" rx="3.7" transform="rotate(9 32 14)" />
    <rect x="14.7" y="7" width="3" height="13" rx="1.5" fill={shade} transform="rotate(-9 16 14)" />
    <rect x="30.3" y="7" width="3" height="13" rx="1.5" fill={shade} transform="rotate(9 32 14)" />
    <ellipse {...body} cx="24" cy="31" rx="15" ry="11.5" />
    <Eyes xs={[17.5, 30.5]} y={29.5} r={3.1} mood={mood} dots />
    <ellipse cx="24" cy="32.5" rx="1.9" ry="1.4" fill={INK} />
    <Cheeks xs={[12.5, 35.5]} y={34} />
  </>
)

const Cactus = ({ body, mood }: Face) => (
  <>
    <path {...limb(body, 7.5)} d="M12 30v-9M36 26v-9" />
    <path {...limb(body, 7)} d="M12 30h6M36 26h-6" />
    <rect {...body} x="15.5" y="11" width="17" height="30" rx="8.5" />
    <g fill={PETAL}>
      <circle cx="20.8" cy="7.5" r="3" />
      <circle cx="27.2" cy="7.5" r="3" />
      <circle cx="24" cy="4.8" r="3" />
    </g>
    <circle cx="24" cy="7.5" r="2" fill={GOLD} />
    <Eyes xs={[19.8, 28.2]} y={21} r={4} mood={mood} />
    <Smile x={24} y={28} width={5} mood={mood} />
  </>
)

const Cyclops = ({ body, mood }: Face) => (
  <>
    <path {...solid(HORN, 2)} d="M14.5 14 11 4.5l9 5zM33.5 14 37 4.5l-9 5z" />
    <rect {...body} x="10.5" y="9.5" width="27" height="31" rx="13" />
    <Eyes xs={[24]} y={22.5} r={8.2} mood={mood} />
    <path {...ink(2.2)} d="M18 34q6 3.6 12 0" />
  </>
)

const Alien = ({ body, mood }: Face) => (
  <>
    <path {...limb(body, 2.8)} d="M17 15 12.5 7M31 15l4.5-8" />
    <circle cx="12" cy="6.5" r="3.2" fill={GOLD} />
    <circle cx="36" cy="6.5" r="3.2" fill={GOLD} />
    <path {...body} d="M24 14.5c10 0 16 5.5 16 12.5S33.5 40.5 24 40.5 8 34 8 27s6-12.5 16-12.5z" />
    <Eyes xs={[14.2, 24, 33.8]} y={25} r={4.3} mood={mood} />
    <Smile x={24} y={33} width={6} mood={mood} />
  </>
)

const Chick = ({ body, mood }: Face) => (
  <>
    <path d="M24 11c-1-3-4-5-6-4 1.5.5 2.5 2 3 4m3 0c0-4 2-7 5-7-1 1.5-1.5 4-1.5 6" fill="none" stroke={GOLD} strokeWidth="2.6" strokeLinecap="round" />
    <circle {...body} cx="24" cy="26.5" r="14.5" />
    <path {...body} d="M8 24c-3 3-3.5 7-1.5 9 2.5-.5 4.5-2 5-4M40 24c3 3 3.5 7 1.5 9-2.5-.5-4.5-2-5-4" />
    <Eyes xs={[17.5, 30.5]} y={23.5} r={3.2} mood={mood} dots />
    <path {...solid(BEAK, 1.5)} d="M20 28.5h8l-4 4.8z" />
  </>
)

const Mushroom = ({ body, mood }: Face) => (
  <>
    <rect x="13" y="20" width="22" height="21.5" rx="9" fill={CREAM} />
    <path {...body} d="M6.5 23C6.5 12.5 14 7 24 7s17.5 5.5 17.5 16c0 1.5-1 2.5-2.5 2.5H9c-1.5 0-2.5-1-2.5-2.5z" />
    <g fill="#fff" opacity=".9">
      <circle cx="16" cy="15.5" r="3" />
      <circle cx="29.5" cy="12.5" r="2.4" />
      <circle cx="35" cy="20" r="2.5" />
      <circle cx="24" cy="21" r="1.8" />
    </g>
    <Eyes xs={[19.5, 28.5]} y={32} r={2.5} mood={mood} dots />
    <Smile x={24} y={35.5} width={4} mood={mood} />
  </>
)

const Cloud = ({ body, mood }: Face) => (
  <>
    <path {...body} d="M14 38.5a8.5 8.5 0 0 1-2.5-16.6A12.5 12.5 0 0 1 35 18.5a10.2 10.2 0 0 1-1 20z" />
    <Eyes xs={[19, 30]} y={27} r={4.6} mood={mood} />
    <Smile x={24.5} y={33} width={4.5} mood={mood} />
  </>
)

const SPIKES = `M${Array.from({ length: 22 }, (_, i) => {
  const angle = (i * Math.PI) / 11 - Math.PI / 2
  const reach = i % 2 ? 13.6 : 19.5
  return `${(24 + reach * Math.cos(angle)).toFixed(1)} ${(25 + reach * Math.sin(angle)).toFixed(1)}`
}).join('L')}z`

const Urchin = ({ body, mood }: Face) => (
  <>
    <path {...body} d={SPIKES} />
    <Eyes xs={[18.7, 29.3]} y={23.5} r={4.7} mood={mood} />
    <Smile x={24} y={30.5} width={5.5} mood={mood} />
  </>
)

const Dragon = ({ body, mood }: Face) => (
  <>
    <path {...solid(GOLD, 2)} d="M11 17 13.5 7.5 20 13l4-8.5L28 13l6.5-5.5L37 17z" />
    <rect {...body} x="8.5" y="14" width="31" height="26.5" rx="11.5" />
    <Eyes xs={[16.5, 31.5]} y={23.5} r={4.7} mood={mood} />
    <path {...ink(2.2)} d="M17.5 33.5h13" />
    <path d="M20 33.8l1.7 3 1.7-3zM25.5 33.8l1.7 3 1.7-3z" fill="#fff" />
  </>
)

const Drop = ({ body, mood }: Face) => (
  <>
    <path {...body} d="M24 5.5c2.5 8 15 12.5 15 24 0 7.5-6.5 11.5-15 11.5S9 37 9 29.5c0-11.5 12.5-16 15-24z" />
    <path d="M14 26c.7-3 2.5-5 4.5-6.7" fill="none" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" opacity=".55" />
    <Eyes xs={[18.5, 29.5]} y={29} r={4.5} mood={mood} />
    <Smile x={24} y={35} width={4.5} mood={mood} />
  </>
)

const Penguin = ({ body, mood }: Face) => (
  <>
    <path {...body} d="M24 6c9 0 13.5 7 13.5 16v5l3.5 7c-2 .5-3 .3-4.3-.3C35 38.5 30.5 41 24 41s-11-2.5-12.7-7.3C10 34.3 9 34.5 7 34l3.5-7v-5C10.5 13 15 6 24 6z" />
    <path d="M24 17.5C21 12.5 13.5 14 13.5 21c0 3 1.5 4.5 1.5 8 0 5.5 3.5 9.5 9 9.5s9-4 9-9.5c0-3.5 1.5-5 1.5-8 0-7-7.5-8.5-10.5-3.5z" fill="#fff" />
    <Eyes xs={[18.7, 29.3]} y={21.5} r={2.7} mood={mood} dots />
    <path {...solid(BEAK, 1.5)} d="M20.8 25.5h6.4L24 29.5z" />
  </>
)

const Bull = ({ body, mood }: Face) => (
  <>
    <path {...solid(HORN, 1.6)} d="M12 18C5 18.5 2.5 12.5 5 6.5c1.5 4 5 5 10 6zM36 18c7 .5 9.5-5.5 7-11.5-1.5 4-5 5-10 6z" />
    <path {...body} d="M24 11.5c8 0 13 5 13 12.5 0 9-5 16.5-13 16.5S11 33 11 24c0-7.5 5-12.5 13-12.5z" />
    <ellipse cx="24" cy="33.5" rx="8.5" ry="5.5" fill={CREAM} />
    <circle cx="21" cy="33.5" r="1.4" fill={INK} />
    <circle cx="27" cy="33.5" r="1.4" fill={INK} />
    <Eyes xs={[18, 30]} y={22.5} r={4.3} mood={mood} />
  </>
)

const DRAWINGS: Record<AgentKind, ComponentType<Face>> = {
  ghost: Ghost,
  cat: Cat,
  bear: Bear,
  frog: Frog,
  bunny: Bunny,
  cactus: Cactus,
  cyclops: Cyclops,
  alien: Alien,
  chick: Chick,
  mushroom: Mushroom,
  cloud: Cloud,
  urchin: Urchin,
  dragon: Dragon,
  drop: Drop,
  penguin: Penguin,
  bull: Bull,
}

// One character in one mood, painted with the gradient of that id.
export function Monster({ kind, mood, shade, gradient }: { kind: AgentKind; mood: AgentMood; shade: string; gradient: string }) {
  const Drawing = DRAWINGS[kind]
  return (
    <>
      <Drawing body={solid(`url(#${gradient})`, 3)} shade={shade} mood={mood} />
      <MoodMark mood={mood} />
    </>
  )
}
