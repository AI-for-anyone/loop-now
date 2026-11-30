import {
  DEFAULT_RELAY_URL,
  ENTRY_PAGE_ORIGIN,
  getRelayAllowedOrigins,
  normalizeOrigin,
} from './env'

describe('env config helpers', () => {
  it('normalizes valid HTTP(S) origins and falls back on blank or invalid URLs', () => {
    expect(normalizeOrigin('https://relay.loop-now.app/v1/extra', DEFAULT_RELAY_URL)).toBe(
      'https://relay.loop-now.app',
    )
    expect(normalizeOrigin('  ', DEFAULT_RELAY_URL)).toBe(DEFAULT_RELAY_URL)
    expect(normalizeOrigin('javascript:alert(1)', DEFAULT_RELAY_URL)).toBe(DEFAULT_RELAY_URL)
    expect(normalizeOrigin('not a url', DEFAULT_RELAY_URL)).toBe(DEFAULT_RELAY_URL)
  })

  it('includes canonical relay origins plus any custom relay override', () => {
    expect(getRelayAllowedOrigins(DEFAULT_RELAY_URL)).toEqual([
      DEFAULT_RELAY_URL,
      ENTRY_PAGE_ORIGIN,
    ])
    expect(getRelayAllowedOrigins('http://127.0.0.1:8787')).toEqual([
      DEFAULT_RELAY_URL,
      ENTRY_PAGE_ORIGIN,
      'http://127.0.0.1:8787',
    ])
  })
})
