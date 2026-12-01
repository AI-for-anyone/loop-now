import type { Schemas } from '@/api/client'

export interface AccountIdentity {
  name: string | null
  email: string | null
}

const present = (value: string | null | undefined): string | null => {
  const trimmed = value?.trim()
  return trimmed ? trimmed : null
}

// Who this computer is signed in as, from what the relay reported: the account's name and email, each null when not
// known (or blank). Both null while signed out. The account id is never used for display.
export function accountIdentity(account: Schemas['RelayAccount'] | null | undefined): AccountIdentity {
  const profile = account?.signedIn ? account.account : null
  return { name: present(profile?.name), email: present(profile?.email) }
}

// Mask an email address for places that stay on screen (and in screenshots): the first two characters, then *** and
// the domain, as in al***@example.com.
export function maskEmail(email: string): string {
  const at = email.indexOf('@')
  const local = at > 0 ? email.slice(0, at) : email
  const domain = at > 0 ? email.slice(at) : ''
  return `${Array.from(local).slice(0, 2).join('')}***${domain}`
}
