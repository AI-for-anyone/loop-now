import { fireEvent, render } from '@testing-library/react-native'
import { SettingsScreen } from './SettingsScreen'

describe('SettingsScreen', () => {
  it('shows account, app version, computers link, and triggers sign-out', async () => {
    const onBack = jest.fn()
    const onOpenComputers = jest.fn()
    const onSignOut = jest.fn()

    const { getByTestId, getByText } = await render(
      <SettingsScreen
        accountLabel="alex@example.com"
        signingOut={false}
        onBack={onBack}
        onOpenComputers={onOpenComputers}
        onSignOut={onSignOut}
      />,
    )

    expect(getByText('alex@example.com')).toBeTruthy()
    expect(getByTestId('settings-version-value')).toBeTruthy()

    await fireEvent.press(getByTestId('settings-computers-link'))
    expect(onOpenComputers).toHaveBeenCalledTimes(1)

    await fireEvent.press(getByTestId('settings-signout-button'))
    expect(onSignOut).toHaveBeenCalledTimes(1)

    await fireEvent.press(getByTestId('settings-back-button'))
    expect(onBack).toHaveBeenCalledTimes(1)
  })
})
