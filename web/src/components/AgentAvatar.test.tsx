import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { AgentAvatar, type AgentAvatarSize } from './AgentAvatar'

const draw = (props: Partial<Parameters<typeof AgentAvatar>[0]> = {}) =>
  render(<AgentAvatar id="01a1334c-040e-73f3-8279-907bd401f2bf" {...props} />).container.firstElementChild as HTMLElement

describe('AgentAvatar', () => {
  it('is a square of the size asked for, 32 px without one', () => {
    const sizes: Record<AgentAvatarSize, string> = { xs: 'size-5', sm: 'size-6', md: 'size-8', lg: 'size-10', xl: 'size-16' }
    for (const [size, box] of Object.entries(sizes)) expect(draw({ size: size as AgentAvatarSize })).toHaveClass(box)
    expect(draw()).toHaveClass('size-8')
  })

  it('is decorative: hidden from screen readers in every mood', () => {
    for (const mood of ['idle', 'busy', 'happy', 'wait', 'sleep'] as const) expect(draw({ mood })).toHaveAttribute('aria-hidden', 'true')
  })
})
