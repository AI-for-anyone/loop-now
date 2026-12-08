import type { Messages } from '../i18n'
import { RelayApiError } from '../relay/types'

// Deleting the Loop Now account from the app (Settings › Account), in the order the relay's contract
// asks (DELETE /v1/app/account in loop-now-backend's docs/api.md):
//   1. the relay forgets the account: its computers' registrations, host credentials and phones;
//   2. only after that answered 204, the Clerk user is deleted with Clerk's own client call;
//   3. the phone forgets the session locally and signs out, without any relay call: the relay already
//      forgot this phone, and a relay call with this person's session would make a new, empty account.
// A failure in 1 or 2 keeps the Clerk user, so the person can simply try again (the relay answers 204
// again when its part is already done).

export type DeleteAccountStage = 'relay' | 'clerk'

export class DeleteAccountError extends Error {
  readonly stage: DeleteAccountStage
  readonly cause: unknown

  constructor(stage: DeleteAccountStage, cause: unknown) {
    super(`Deleting the account failed at the ${stage} step`)
    this.name = 'DeleteAccountError'
    this.stage = stage
    this.cause = cause
  }
}

export interface DeleteAccountDeps {
  deleteRelayAccount: () => Promise<void>
  deleteClerkUser: () => Promise<void>
  // Local cleanup and Clerk sign-out once the account is gone; never calls the relay.
  finishSignOut: () => Promise<void>
}

export async function performDeleteAccount(deps: DeleteAccountDeps): Promise<void> {
  try {
    await deps.deleteRelayAccount()
  } catch (cause) {
    throw new DeleteAccountError('relay', cause)
  }

  try {
    await deps.deleteClerkUser()
  } catch (cause) {
    throw new DeleteAccountError('clerk', cause)
  }

  try {
    await deps.finishSignOut()
  } catch {
    // The account is gone either way; leftovers on the phone belong to a user that no longer exists.
  }
}

// What the person reads when deleting stopped: the account is kept in every case.
export function describeDeleteAccountError(error: unknown, t: Messages): string {
  if (error instanceof DeleteAccountError && error.stage === 'clerk') {
    return t.settings.deleteAccountFailedClerk
  }
  const cause = error instanceof DeleteAccountError ? error.cause : error
  if (cause instanceof RelayApiError && cause.code === 'unreachable') {
    return t.settings.deleteAccountFailedUnreachable
  }
  return t.settings.deleteAccountFailed
}
