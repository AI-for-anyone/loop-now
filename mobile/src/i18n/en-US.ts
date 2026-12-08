// Authoritative English UI copy for the Loop Now mobile app.
// Every user-facing string lives here and in zh-CN.ts (type-checked against Messages).

export interface Messages {
  app: {
    brandFirst: string
    brandSecond: string
    name: string
    configMissingTitle: string
    configMissingBody: string
  }
  signIn: {
    title: string
    subtitle: string
    continueWithGoogle: string
    continueWithGitHub: string
    continueWithApple: string
    continuingWithGoogle: string
    continuingWithGitHub: string
    continuingWithApple: string
    orDivider: string
    emailLabel: string
    emailPlaceholder: string
    continueButton: string
    sendingCode: string
    codeTitle: string
    codeSubtitle: (email: string) => string
    codeLabel: string
    codePlaceholder: string
    verifyButton: string
    verifying: string
    resendCode: string
    codeResent: string
    useDifferentEmail: string
    createAccountPrompt: string
    createAccountAction: string
    signInPrompt: string
    signInAction: string
    createTitle: string
    createSubtitle: string
    emailRequired: string
    codeRequired: string
    sessionExpiredNotice: string
    accountDeletedNotice: string
    genericError: string
    nativeApiDisabled: string
    ssoCallbackInvalid: string
    ssoIncomplete: string
    ssoAccountExists: string
    ssoNotEnabled: string
    lookAroundAction: string
    lookAroundHint: string
    lookAroundFailed: string
  }
  computers: {
    title: string
    signedInAs: (account: string) => string
    settingsButton: string
    signOutButton: string
    online: string
    offline: string
    unnamed: string
    lastSeen: (formatted: string) => string
    neverConnected: string
    emptyTitle: string
    emptyIntro: string
    emptyStep1: string
    emptyStep2: string
    emptyStep3: string
    refreshButton: string
    loading: string
    loadErrorTitle: string
    retry: string
    offlineAlertTitle: string
    offlineAlertBody: (name: string) => string
    dismiss: string
  }
  workspace: {
    backToComputers: string
    switchComputer: string
    switcherTitle: string
    currentBadge: string
    allComputers: string
    settings: string
    reload: string
    openingTitle: (name: string) => string
    openingBody: string
    repairingBody: string
    openErrorTitle: string
    tryAgain: string
    openErrors: {
      offline: string
      notFound: string
      refused: string
      outdated: string
      timeout: string
      notConfigured: string
      unauthorized: string
      unreachable: string
      generic: string
    }
    webviewErrorTitle: string
    webviewErrorBody: string
    externalLinkFailed: string
  }
  settings: {
    title: string
    back: string
    accountSection: string
    signedInLabel: string
    signOut: string
    signingOut: string
    deleteAccount: string
    deleteAccountHint: string
    deletingAccount: string
    deleteAccountConfirmTitle: string
    deleteAccountConfirmBody: string
    deleteAccountConfirmContinue: string
    deleteAccountFinalTitle: string
    deleteAccountFinalBody: (account: string) => string
    deleteAccountFinalAction: string
    deleteAccountCancel: string
    deleteAccountFailed: string
    deleteAccountFailedUnreachable: string
    deleteAccountFailedClerk: string
    notificationsSection: string
    notificationsToggleLabel: string
    notificationsPrivacyNote: string
    notificationsPrivacyNoteIos: string
    notificationsPermissionDenied: string
    notificationsUnsupported: string
    notificationsSyncError: string
    notificationsIosNotReady: string
    notificationsKindsLabel: string
    kinds: {
      approval_requested: { label: string; hint: string }
      question_asked: { label: string; hint: string }
      task_finished: { label: string; hint: string }
      task_blocked: { label: string; hint: string }
      reply_finished: { label: string; hint: string }
    }
    androidSettingsLink: string
    androidSettingsHint: string
    systemSettingsLink: string
    iosSettingsHint: string
    computersSection: string
    computersLink: string
    computersHint: string
    aboutSection: string
    versionLabel: string
    appearanceLabel: string
    appearanceSystemLight: string
    appearanceSystemDark: string
    languageLabel: string
    languageSystem: string
  }
  notifications: {
    channels: {
      approvals: { name: string; description: string }
      questions: { name: string; description: string }
      tasks: { name: string; description: string }
      replies: { name: string; description: string }
    }
    promptTitle: string
    promptReason: string
    promptAllow: string
    promptNotNow: string
    bannerOpen: string
    bannerDismiss: string
    routeNotFound: string
    routeOffline: (name: string) => string
  }
  time: {
    justNow: string
    minutesAgo: (minutes: number) => string
    hoursAgo: (hours: number) => string
    daysAgo: (days: number) => string
  }
}

export const enUS: Messages = {
  app: {
    brandFirst: 'Loop',
    brandSecond: 'Now',
    name: 'Loop Now',
    configMissingTitle: 'Missing configuration',
    configMissingBody: 'EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY is not set. Build with the local Clerk environment script.',
  },
  signIn: {
    title: 'Sign in to Loop Now',
    subtitle: 'Access your computers and Agents from your phone.',
    continueWithGoogle: 'Continue with Google',
    continueWithGitHub: 'Continue with GitHub',
    continueWithApple: 'Continue with Apple',
    continuingWithGoogle: 'Continuing with Google...',
    continuingWithGitHub: 'Continuing with GitHub...',
    continuingWithApple: 'Continuing with Apple...',
    orDivider: 'or',
    emailLabel: 'Email address',
    emailPlaceholder: 'you@example.com',
    continueButton: 'Continue with email',
    sendingCode: 'Sending code...',
    codeTitle: 'Check your email',
    codeSubtitle: (email: string) => `Enter the 6-digit verification code sent to ${email}.`,
    codeLabel: 'Verification code',
    codePlaceholder: '123456',
    verifyButton: 'Verify and continue',
    verifying: 'Verifying...',
    resendCode: 'Resend code',
    codeResent: 'A new code was sent.',
    useDifferentEmail: 'Use a different email',
    createAccountPrompt: 'New to Loop Now?',
    createAccountAction: 'Create an account',
    signInPrompt: 'Already have an account?',
    signInAction: 'Sign in',
    createTitle: 'Create your Loop Now account',
    createSubtitle: 'Continue with Google, GitHub, or your email address.',
    emailRequired: 'Enter your email address.',
    codeRequired: 'Enter the verification code.',
    sessionExpiredNotice: 'Your sign-in session expired. Sign in again to continue.',
    accountDeletedNotice: 'Your Loop Now account was deleted.',
    genericError: 'Could not complete sign-in. Check your details and try again.',
    nativeApiDisabled: 'Native sign-in is disabled on this Clerk instance. Ask the maintainer to enable Clerk Native API.',
    ssoCallbackInvalid: 'Could not finish sign-in from the browser callback. Please try again.',
    ssoIncomplete: 'Sign-in could not be completed with this provider. Try again or continue with your email address.',
    ssoAccountExists: 'An account with this email already exists. Sign in with your email address instead.',
    ssoNotEnabled: 'This sign-in method is not enabled on this Clerk instance.',
    lookAroundAction: 'Look around first',
    lookAroundHint: 'A demo of the console with sample Agents. No account needed.',
    lookAroundFailed: "Couldn't open the demo. Visit loop-now.app/demo in a browser.",
  },
  computers: {
    title: 'Your computers',
    signedInAs: (account: string) => `Signed in as ${account}`,
    settingsButton: 'Settings',
    signOutButton: 'Sign out',
    online: 'Online',
    offline: 'Offline',
    unnamed: 'Unnamed computer',
    lastSeen: (formatted: string) => `Last seen ${formatted}`,
    neverConnected: 'Not connected yet',
    emptyTitle: 'No computers yet',
    emptyIntro: 'Connect a computer to open its Loop Now console here:',
    emptyStep1: '1. Install and open Loop Now on your computer.',
    emptyStep2: '2. Open Settings › Remote access and sign in with this Loop Now account.',
    emptyStep3: '3. Turn on "Allow access from phones".',
    refreshButton: 'Refresh',
    loading: 'Loading your computers...',
    loadErrorTitle: 'Could not load your computers',
    retry: 'Try again',
    offlineAlertTitle: 'Computer is offline',
    offlineAlertBody: (name: string) =>
      `${name} is offline. Turn on the computer, keep Loop Now running, and make sure "Allow access from phones" is turned on.`,
    dismiss: 'OK',
  },
  workspace: {
    backToComputers: 'Back to your computers',
    switchComputer: 'Switch computer',
    switcherTitle: 'Your computers',
    currentBadge: 'Current',
    allComputers: 'All computers',
    settings: 'Settings',
    reload: 'Reload',
    openingTitle: (name: string) => `Opening ${name}...`,
    openingBody: 'Connecting securely to your computer.',
    repairingBody: 'Device session ended. Reconnecting with your Loop Now account...',
    openErrorTitle: 'Could not open computer',
    tryAgain: 'Try again',
    openErrors: {
      offline: 'This computer is offline. Turn on the computer, keep Loop Now running, and make sure access from phones is on.',
      notFound: 'This computer is no longer on this account. Refresh the list or sign in with another account.',
      refused: 'The computer refused the connection. Try again in a moment.',
      outdated: 'Loop Now on this computer is too old to open from the app. Update Loop Now on that computer first.',
      timeout: 'The computer did not answer within 10 seconds. Check its connection and try again.',
      notConfigured: 'The Loop Now relay cannot open computers right now. Try again later.',
      unauthorized: 'Your session expired. Sign in again to open this computer.',
      unreachable: 'Could not reach the Loop Now relay. Check your internet connection and try again.',
      generic: 'Could not open this computer. Try again later.',
    },
    webviewErrorTitle: 'Could not load console',
    webviewErrorBody: 'The computer may have gone offline or your network changed.',
    externalLinkFailed: 'Could not open the link in your browser.',
  },
  settings: {
    title: 'Settings',
    back: 'Back',
    accountSection: 'Account',
    signedInLabel: 'Signed in as',
    signOut: 'Sign out',
    signingOut: 'Signing out...',
    deleteAccount: 'Delete account',
    deleteAccountHint: 'Deletes your Loop Now account and signs this phone out.',
    deletingAccount: 'Deleting account...',
    deleteAccountConfirmTitle: 'Delete your Loop Now account?',
    deleteAccountConfirmBody:
      'Your account and what is registered with it will be deleted. To only leave this phone, sign out instead.',
    deleteAccountConfirmContinue: 'Continue',
    deleteAccountFinalTitle: 'This cannot be undone',
    deleteAccountFinalBody: (account: string) =>
      `Deleting ${account} removes:\n\n` +
      '• this Loop Now account\n' +
      "• your computers' registrations: their loop-now.app addresses stop working and they show as signed out\n" +
      "• this phone's notifications\n\n" +
      'Loop Now on your computers and their data stay as they are.',
    deleteAccountFinalAction: 'Delete account',
    deleteAccountCancel: 'Cancel',
    deleteAccountFailed: 'Your account was not deleted. Try again in a moment.',
    deleteAccountFailedUnreachable:
      "Couldn't reach Loop Now, so your account was not deleted. Check your connection and try again.",
    deleteAccountFailedClerk:
      'Your computers and notifications were removed, but the sign-in account could not be deleted. Try again to finish.',
    notificationsSection: 'Notifications',
    notificationsToggleLabel: 'Push notifications',
    notificationsPrivacyNote:
      "Sends only who needs you and where through Google's push service — never conversation content.",
    notificationsPrivacyNoteIos:
      "Sends only who needs you and where through Apple's push service — never conversation content.",
    notificationsPermissionDenied:
      'Notifications are turned off in system settings. Enable them there to receive alerts.',
    notificationsUnsupported: 'Push notifications are not available on this device.',
    notificationsSyncError: 'Could not update notification settings with the relay. Try again.',
    notificationsIosNotReady:
      "The relay can't send notifications to iPhones yet. They start on their own once it is updated.",
    notificationsKindsLabel: 'Notify me about',
    kinds: {
      approval_requested: {
        label: 'Approvals',
        hint: 'When an Agent waits for your approval',
      },
      question_asked: {
        label: 'Questions',
        hint: 'When an Agent or task asks you a question',
      },
      task_finished: {
        label: 'Finished tasks',
        hint: 'When a task completes',
      },
      task_blocked: {
        label: 'Stuck tasks',
        hint: 'When a task stops and waits for you',
      },
      reply_finished: {
        label: 'Long replies',
        hint: 'When an Agent finishes a reply over a minute',
      },
    },
    androidSettingsLink: 'Android notification settings',
    androidSettingsHint: 'Manage channels, sound, and system permission.',
    systemSettingsLink: 'System notification settings',
    iosSettingsHint: 'Manage alerts, sounds, and system permission.',
    computersSection: 'Navigation',
    computersLink: 'Your computers',
    computersHint: 'View online and offline computers on this account.',
    aboutSection: 'About',
    versionLabel: 'App version',
    appearanceLabel: 'Appearance',
    appearanceSystemLight: 'System (Light)',
    appearanceSystemDark: 'System (Dark)',
    languageLabel: 'Language',
    languageSystem: 'System (English)',
  },
  notifications: {
    channels: {
      approvals: {
        name: 'Approvals',
        description: 'When an Agent waits for your approval',
      },
      questions: {
        name: 'Questions',
        description: 'When an Agent or task asks you a question',
      },
      tasks: {
        name: 'Tasks',
        description: 'When a task finishes or gets stuck',
      },
      replies: {
        name: 'Replies',
        description: 'When an Agent finishes a long reply',
      },
    },
    promptTitle: 'Stay notified away from your desk',
    promptReason:
      'Allow notifications so Loop Now can alert you when an Agent needs approval, asks a question, or a task finishes.',
    promptAllow: 'Allow notifications',
    promptNotNow: 'Not now',
    bannerOpen: 'Open',
    bannerDismiss: 'Dismiss notification',
    routeNotFound: 'That computer is no longer on this account.',
    routeOffline: (name: string) =>
      `${name} is offline right now. Turn it on with phone access enabled to open it.`,
  },
  time: {
    justNow: 'just now',
    minutesAgo: (minutes: number) => `${minutes}m ago`,
    hoursAgo: (hours: number) => `${hours}h ago`,
    daysAgo: (days: number) => `${days}d ago`,
  },
}
