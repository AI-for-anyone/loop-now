import { fireEvent, render } from '@testing-library/react-native'
import type { RelayHost } from '../relay/types'
import { ComputersScreen } from './ComputersScreen'

const ONLINE_HOST: RelayHost = {
  id: 'host-1',
  name: 'Studio Mac',
  hostname: 'studio.loop-now.app',
  url: 'https://studio.loop-now.app',
  online: true,
  lastSeenAt: '2026-11-30T06:00:00.000Z',
}

const OFFLINE_HOST: RelayHost = {
  id: 'host-2',
  name: 'Travel MacBook',
  hostname: 'travel.loop-now.app',
  url: 'https://travel.loop-now.app',
  online: false,
  lastSeenAt: '2026-11-29T18:00:00.000Z',
}

describe('ComputersScreen', () => {
  it('lists online and offline computers, opens online ones, and shows offline notice without opening', async () => {
    const onOpenHost = jest.fn()
    const onOpenSettings = jest.fn()
    const onSignOut = jest.fn()

    const { getByTestId, getByText, queryByTestId } = await render(
      <ComputersScreen
        hosts={[ONLINE_HOST, OFFLINE_HOST]}
        loading={false}
        refreshing={false}
        errorMessage={null}
        accountLabel="alex@example.com"
        signingOut={false}
        onRefresh={jest.fn()}
        onOpenHost={onOpenHost}
        onOpenSettings={onOpenSettings}
        onSignOut={onSignOut}
      />,
    )

    expect(getByText('Studio Mac')).toBeTruthy()
    expect(getByText('Travel MacBook')).toBeTruthy()
    expect(getByText('Signed in as alex@example.com')).toBeTruthy()
    expect(queryByTestId('offline-host-notice')).toBeNull()

    await fireEvent.press(getByTestId('computer-row-host-2'))
    expect(onOpenHost).not.toHaveBeenCalled()
    expect(getByTestId('offline-host-notice')).toBeTruthy()

    await fireEvent.press(getByTestId('computer-row-host-1'))
    expect(onOpenHost).toHaveBeenCalledWith(ONLINE_HOST)
    expect(queryByTestId('offline-host-notice')).toBeNull()

    await fireEvent.press(getByTestId('open-settings-button'))
    expect(onOpenSettings).toHaveBeenCalledTimes(1)

    await fireEvent.press(getByTestId('computers-signout-button'))
    expect(onSignOut).toHaveBeenCalledTimes(1)
  })

  it('shows setup instructions in the empty state', async () => {
    const { getByTestId, getByText } = await render(
      <ComputersScreen
        hosts={[]}
        loading={false}
        refreshing={false}
        errorMessage={null}
        accountLabel="alex@example.com"
        signingOut={false}
        onRefresh={jest.fn()}
        onOpenHost={jest.fn()}
        onOpenSettings={jest.fn()}
        onSignOut={jest.fn()}
      />,
    )

    expect(getByTestId('computers-empty-state')).toBeTruthy()
    expect(getByText('No computers yet')).toBeTruthy()
  })

  it('shows one-line notification permission prompt and route notice when provided', async () => {
    const onAllow = jest.fn()
    const onDismissPrompt = jest.fn()
    const onDismissNotice = jest.fn()

    const { getByTestId, getByText } = await render(
      <ComputersScreen
        hosts={[ONLINE_HOST]}
        loading={false}
        refreshing={false}
        errorMessage={null}
        accountLabel="alex@example.com"
        signingOut={false}
        showNotificationPrompt
        notificationNotice="That computer is no longer on this account."
        onRefresh={jest.fn()}
        onOpenHost={jest.fn()}
        onOpenSettings={jest.fn()}
        onSignOut={jest.fn()}
        onAllowNotifications={onAllow}
        onDismissNotificationPrompt={onDismissPrompt}
        onDismissNotificationNotice={onDismissNotice}
      />,
    )

    expect(getByTestId('notification-permission-prompt')).toBeTruthy()
    expect(getByText(/when an Agent needs approval/i)).toBeTruthy()
    await fireEvent.press(getByTestId('notification-prompt-allow'))
    expect(onAllow).toHaveBeenCalledTimes(1)
    await fireEvent.press(getByTestId('notification-prompt-dismiss'))
    expect(onDismissPrompt).toHaveBeenCalledTimes(1)

    expect(getByTestId('notification-route-notice')).toBeTruthy()
    await fireEvent.press(getByTestId('notification-route-notice-dismiss'))
    expect(onDismissNotice).toHaveBeenCalledTimes(1)
  })
})
