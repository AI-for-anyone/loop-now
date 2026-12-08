import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { DemoBanner } from './DemoBanner'

describe('DemoBanner', () => {
  it('says that nothing runs and links to the website’s home page', () => {
    render(<DemoBanner />)
    expect(screen.getByRole('note')).toHaveTextContent('DemoNothing here runs: sample data and canned replies.')
    expect(screen.getByRole('link', { name: 'Install Loop Now' })).toHaveAttribute('href', '/')
  })
})
