import { describe, expect, it } from 'vitest'
import type { Schemas } from '@/api/client'
import { accountIdentity, maskEmail } from './account-identity'

const base: Schemas['RelayAccount'] = {
  relayUrl: 'https://relay.loop-now.app',
  signedIn: true,
  accountId: 'c73ac00f-1d2e-4f5a-8b9c-0d1e2f3a4b5c',
  account: null,
  signedInAt: '2026-11-30T10:00:00Z',
  signIn: null,
  error: null,
}

describe('accountIdentity', () => {
  it('takes the name and email the relay reported', () => {
    expect(accountIdentity({ ...base, account: { name: 'Alice Liddell', email: 'alice@example.com' } })).toEqual({
      name: 'Alice Liddell',
      email: 'alice@example.com',
    })
  })

  it('treats blank values and an unknown account as none, never the account id', () => {
    expect(accountIdentity({ ...base, account: { name: '  ', email: 'alice@example.com' } })).toEqual({ name: null, email: 'alice@example.com' })
    expect(accountIdentity({ ...base, account: { name: null, email: null } })).toEqual({ name: null, email: null })
    expect(accountIdentity(base)).toEqual({ name: null, email: null })
    expect(accountIdentity(undefined)).toEqual({ name: null, email: null })
  })

  it('shows nothing while signed out', () => {
    expect(
      accountIdentity({ ...base, signedIn: false, accountId: null, account: { name: 'Alice Liddell', email: 'alice@example.com' } }),
    ).toEqual({ name: null, email: null })
  })
})

describe('maskEmail', () => {
  it('keeps the first two characters and the domain', () => {
    expect(maskEmail('alice@example.com')).toBe('al***@example.com')
    expect(maskEmail('a@example.com')).toBe('a***@example.com')
  })

  it('does not split a character made of two code units', () => {
    expect(maskEmail('😀bob@example.com')).toBe('😀b***@example.com')
  })

  it('masks a value without an @ too', () => {
    expect(maskEmail('alice')).toBe('al***')
  })
})
