import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import * as WebBrowser from 'expo-web-browser'
import { useClerk, useSignIn, useSignUp, useSSO } from '@clerk/expo'
import { BrandWordmark } from '../components/BrandWordmark'
import { DEMO_URL } from '../config/env'
import { useI18n } from '../i18n'
import { useTheme } from '../theme/useTheme'
import {
  completeStandaloneSsoCallback,
  describeClerkError,
  finalizeSsoFlowResult,
  getSsoRedirectUrl,
  isOAuthStrategyEnabled,
  type OAuthProviderStrategy,
  type StandaloneClerkClientLike,
} from './sso'

// Complete any pending web-browser auth session when returning from OAuth.
if (typeof WebBrowser.maybeCompleteAuthSession === 'function') {
  WebBrowser.maybeCompleteAuthSession()
}

// eslint-disable-next-line @typescript-eslint/no-require-imports
const APP_ICON = require('../../assets/icon.png')
// eslint-disable-next-line @typescript-eslint/no-require-imports
const GOOGLE_LOGO = require('../../assets/google-logo.png')
// eslint-disable-next-line @typescript-eslint/no-require-imports
const GITHUB_LOGO_DARK_INK = require('../../assets/github-logo.png')
// eslint-disable-next-line @typescript-eslint/no-require-imports
const GITHUB_LOGO_LIGHT_INK = require('../../assets/github-logo-light.png')
// eslint-disable-next-line @typescript-eslint/no-require-imports
const APPLE_LOGO_DARK_INK = require('../../assets/apple-logo.png')
// eslint-disable-next-line @typescript-eslint/no-require-imports
const APPLE_LOGO_LIGHT_INK = require('../../assets/apple-logo-light.png')

const handledInitialCallbackUrls = new Set<string>()

export function resetHandledSsoInitialUrlsForTest(): void {
  handledInitialCallbackUrls.clear()
}

export interface SignInScreenProps {
  sessionExpired?: boolean
  // The person just deleted their account in Settings.
  accountDeleted?: boolean
}

export function SignInScreen({ sessionExpired = false, accountDeleted = false }: SignInScreenProps) {
  const { colors, mode: themeMode, radii } = useTheme()
  const { t } = useI18n()
  const clerk = useClerk()
  const { signIn, fetchStatus: signInStatus } = useSignIn()
  const { signUp, fetchStatus: signUpStatus } = useSignUp()
  const { startSSOFlow } = useSSO()

  const [mode, setMode] = useState<'signIn' | 'signUp'>('signIn')
  const [step, setStep] = useState<'email' | 'code'>('email')
  const [mfaStep, setMfaStep] = useState(false)
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [errorText, setErrorText] = useState<string | null>(null)
  const [infoText, setInfoText] = useState<string | null>(null)
  const [emailSubmitting, setEmailSubmitting] = useState(false)
  const [activeOAuthStrategy, setActiveOAuthStrategy] = useState<OAuthProviderStrategy | null>(null)

  const ssoInFlightRef = useRef(false)
  const mountedRef = useRef(true)

  const emailBusy = emailSubmitting || signInStatus === 'fetching' || signUpStatus === 'fetching'
  const busy = emailBusy || activeOAuthStrategy !== null
  // Sign in with Apple goes through Clerk's browser hand-off like Google and GitHub (no native Apple
  // entitlement: app.config.ts keeps appleSignIn off), and shows only when the instance has Apple on.
  const appleSignInEnabled = isOAuthStrategyEnabled(clerk, 'oauth_apple') === true

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // Warm up Chrome Custom Tabs on Android to make OAuth handoff faster.
  useEffect(() => {
    if (Platform.OS !== 'android') return
    void WebBrowser.warmUpAsync().catch(() => {})
    return () => {
      void WebBrowser.coolDownAsync().catch(() => {})
    }
  }, [])

  const handleStandaloneCallbackUrl = useCallback(
    async (rawUrl: string | null | undefined) => {
      if (!rawUrl || ssoInFlightRef.current) return
      const outcome = await completeStandaloneSsoCallback({
        url: rawUrl,
        clerk: clerk as unknown as StandaloneClerkClientLike,
        t,
      })
      if (!mountedRef.current) return
      if (outcome.status === 'error') {
        setInfoText(null)
        setErrorText(outcome.message)
      }
    },
    [clerk, t],
  )

  // Handle direct or cold-launched loopnow://sso-callback intents outside an active WebBrowser session.
  useEffect(() => {
    void Linking.getInitialURL()
      .then((initialUrl) => {
        if (!initialUrl || handledInitialCallbackUrls.has(initialUrl)) return
        handledInitialCallbackUrls.add(initialUrl)
        return handleStandaloneCallbackUrl(initialUrl)
      })
      .catch(() => {})

    const subscription = Linking.addEventListener('url', ({ url }) => {
      void handleStandaloneCallbackUrl(url)
    })
    return () => {
      subscription.remove()
    }
  }, [handleStandaloneCallbackUrl])

  const resetFlow = async (nextMode: 'signIn' | 'signUp') => {
    setErrorText(null)
    setInfoText(null)
    setCode('')
    setStep('email')
    setMfaStep(false)
    setMode(nextMode)
    try {
      await signIn.reset()
      await signUp.reset()
    } catch {
      // Ignore reset errors when no attempt is active.
    }
  }

  const handleOAuthSignIn = async (strategy: OAuthProviderStrategy) => {
    if (busy) return
    setErrorText(null)
    setInfoText(null)
    setActiveOAuthStrategy(strategy)
    ssoInFlightRef.current = true
    try {
      const result = await startSSOFlow({
        strategy,
        redirectUrl: getSsoRedirectUrl(),
      })
      const outcome = await finalizeSsoFlowResult(result, t)
      if (!mountedRef.current) return
      if (outcome.status === 'error') {
        setErrorText(outcome.message)
      }
    } catch (cause) {
      if (mountedRef.current) {
        setErrorText(describeClerkError(cause, t))
      }
    } finally {
      ssoInFlightRef.current = false
      if (mountedRef.current) {
        setActiveOAuthStrategy(null)
      }
    }
  }

  // "Look around first": the hosted demo of the console in the app's browser view, no account needed.
  const handleLookAround = async () => {
    setErrorText(null)
    try {
      await WebBrowser.openBrowserAsync(DEMO_URL)
      return
    } catch {
      // No in-app browser view (e.g. no Custom Tabs browser on Android): try the system browser.
    }
    try {
      await Linking.openURL(DEMO_URL)
    } catch {
      if (mountedRef.current) setErrorText(t.signIn.lookAroundFailed)
    }
  }

  const handleSendCode = async () => {
    const trimmedEmail = email.trim()
    if (!trimmedEmail) {
      setErrorText(t.signIn.emailRequired)
      return
    }
    setErrorText(null)
    setInfoText(null)
    setEmailSubmitting(true)
    try {
      if (mode === 'signIn') {
        const res = await signIn.emailCode.sendCode({ emailAddress: trimmedEmail })
        if (res.error) {
          setErrorText(describeClerkError(res.error, t))
          return
        }
        setStep('code')
        setMfaStep(false)
      } else {
        const createRes = await signUp.create({ emailAddress: trimmedEmail })
        if (createRes.error) {
          setErrorText(describeClerkError(createRes.error, t))
          return
        }
        const sendRes = await signUp.verifications.sendEmailCode()
        if (sendRes.error) {
          setErrorText(describeClerkError(sendRes.error, t))
          return
        }
        setStep('code')
        setMfaStep(false)
      }
    } catch (cause) {
      setErrorText(describeClerkError(cause, t))
    } finally {
      setEmailSubmitting(false)
    }
  }

  const handleVerifyCode = async () => {
    const trimmedCode = code.trim()
    if (!trimmedCode) {
      setErrorText(t.signIn.codeRequired)
      return
    }
    setErrorText(null)
    setInfoText(null)
    setEmailSubmitting(true)
    try {
      if (mode === 'signIn') {
        const verifyRes = mfaStep
          ? await signIn.mfa.verifyEmailCode({ code: trimmedCode })
          : await signIn.emailCode.verifyCode({ code: trimmedCode })
        if (verifyRes.error) {
          setErrorText(describeClerkError(verifyRes.error, t))
          return
        }
        if (signIn.status === 'complete') {
          const finRes = await signIn.finalize()
          if (finRes.error) {
            setErrorText(describeClerkError(finRes.error, t))
          }
          return
        }
        if (signIn.status === 'needs_client_trust' || signIn.status === 'needs_second_factor') {
          const mfaSend = await signIn.mfa.sendEmailCode()
          if (mfaSend.error) {
            setErrorText(describeClerkError(mfaSend.error, t))
            return
          }
          setMfaStep(true)
          setCode('')
          setInfoText(t.signIn.codeResent)
          return
        }
        setErrorText(t.signIn.genericError)
      } else {
        const verifyRes = await signUp.verifications.verifyEmailCode({ code: trimmedCode })
        if (verifyRes.error) {
          setErrorText(describeClerkError(verifyRes.error, t))
          return
        }
        if (signUp.status === 'complete') {
          const finRes = await signUp.finalize()
          if (finRes.error) {
            setErrorText(describeClerkError(finRes.error, t))
          }
          return
        }
        setErrorText(t.signIn.genericError)
      }
    } catch (cause) {
      setErrorText(describeClerkError(cause, t))
    } finally {
      setEmailSubmitting(false)
    }
  }

  const handleResend = async () => {
    if (busy) return
    setErrorText(null)
    setInfoText(null)
    setEmailSubmitting(true)
    try {
      const res =
        mode === 'signIn'
          ? mfaStep
            ? await signIn.mfa.sendEmailCode()
            : await signIn.emailCode.sendCode()
          : await signUp.verifications.sendEmailCode()
      if (res.error) {
        setErrorText(describeClerkError(res.error, t))
        return
      }
      setInfoText(t.signIn.codeResent)
    } catch (cause) {
      setErrorText(describeClerkError(cause, t))
    } finally {
      setEmailSubmitting(false)
    }
  }

  const heading =
    step === 'code'
      ? t.signIn.codeTitle
      : mode === 'signIn'
        ? t.signIn.title
        : t.signIn.createTitle
  const subtitle =
    step === 'code'
      ? t.signIn.codeSubtitle(email.trim())
      : mode === 'signIn'
        ? t.signIn.subtitle
        : t.signIn.createSubtitle

  const githubLogo = themeMode === 'dark' ? GITHUB_LOGO_LIGHT_INK : GITHUB_LOGO_DARK_INK
  const appleLogo = themeMode === 'dark' ? APPLE_LOGO_LIGHT_INK : APPLE_LOGO_DARK_INK

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.surfaceCanvas }]}>
      <KeyboardAvoidingView
        testID="signin-keyboard-avoiding"
        style={styles.flex}
        behavior="padding"
      >
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.brandBlock}>
            <Image
              source={APP_ICON}
              style={[styles.icon, { borderColor: colors.hairline }]}
              accessibilityIgnoresInvertColors
            />
            <BrandWordmark size="lg" />
          </View>

          <View
            style={[
              styles.card,
              {
                backgroundColor: colors.surfaceElevated,
                borderColor: colors.hairlineStrong,
                borderRadius: radii.panel,
              },
            ]}
          >
            <Text style={[styles.title, { color: colors.ink }]}>{heading}</Text>
            <Text style={[styles.subtitle, { color: colors.ink500 }]}>{subtitle}</Text>

            {accountDeleted && !sessionExpired && !errorText && (
              <View
                testID="account-deleted-notice"
                style={[
                  styles.banner,
                  {
                    backgroundColor: colors.tintGreen,
                    borderColor: colors.green,
                    borderRadius: radii.ticket,
                  },
                ]}
              >
                <Text style={[styles.bannerText, { color: colors.greenText }]}>
                  {t.signIn.accountDeletedNotice}
                </Text>
              </View>
            )}

            {sessionExpired && !errorText && (
              <View
                testID="session-expired-notice"
                style={[
                  styles.banner,
                  {
                    backgroundColor: colors.tintYellow,
                    borderColor: colors.hairline,
                    borderRadius: radii.ticket,
                  },
                ]}
              >
                <Text style={[styles.bannerText, { color: colors.ink700 }]}>
                  {t.signIn.sessionExpiredNotice}
                </Text>
              </View>
            )}

            {errorText && (
              <View
                testID="signin-error-banner"
                accessibilityRole="alert"
                style={[
                  styles.banner,
                  {
                    backgroundColor: colors.tintRed,
                    borderColor: colors.red,
                    borderRadius: radii.ticket,
                  },
                ]}
              >
                <Text style={[styles.bannerText, { color: colors.redText }]}>{errorText}</Text>
              </View>
            )}

            {infoText && (
              <View
                style={[
                  styles.banner,
                  {
                    backgroundColor: colors.tintGreen,
                    borderColor: colors.green,
                    borderRadius: radii.ticket,
                  },
                ]}
              >
                <Text style={[styles.bannerText, { color: colors.greenText }]}>{infoText}</Text>
              </View>
            )}

            {step === 'email' ? (
              <>
                <View style={styles.oauthSection}>
                  <Pressable
                    testID="signin-oauth-google-button"
                    accessibilityRole="button"
                    accessibilityLabel={t.signIn.continueWithGoogle}
                    disabled={busy}
                    onPress={() => void handleOAuthSignIn('oauth_google')}
                    style={({ pressed }) => [
                      styles.oauthButton,
                      {
                        backgroundColor: pressed ? colors.surfaceHover : colors.surfaceControl,
                        borderColor: colors.hairlineStrong,
                        borderRadius: radii.ticket,
                        opacity: busy ? 0.7 : 1,
                      },
                    ]}
                  >
                    {activeOAuthStrategy === 'oauth_google' ? (
                      <View style={styles.buttonRow}>
                        <ActivityIndicator size="small" color={colors.ink} />
                        <Text style={[styles.oauthButtonText, { color: colors.ink }]}>
                          {t.signIn.continuingWithGoogle}
                        </Text>
                      </View>
                    ) : (
                      <View style={styles.oauthButtonRow}>
                        <Image
                          source={GOOGLE_LOGO}
                          style={styles.oauthLogo}
                          resizeMode="contain"
                          accessibilityIgnoresInvertColors
                        />
                        <Text style={[styles.oauthButtonText, { color: colors.ink }]}>
                          {t.signIn.continueWithGoogle}
                        </Text>
                      </View>
                    )}
                  </Pressable>

                  <Pressable
                    testID="signin-oauth-github-button"
                    accessibilityRole="button"
                    accessibilityLabel={t.signIn.continueWithGitHub}
                    disabled={busy}
                    onPress={() => void handleOAuthSignIn('oauth_github')}
                    style={({ pressed }) => [
                      styles.oauthButton,
                      {
                        backgroundColor: pressed ? colors.surfaceHover : colors.surfaceControl,
                        borderColor: colors.hairlineStrong,
                        borderRadius: radii.ticket,
                        opacity: busy ? 0.7 : 1,
                      },
                    ]}
                  >
                    {activeOAuthStrategy === 'oauth_github' ? (
                      <View style={styles.buttonRow}>
                        <ActivityIndicator size="small" color={colors.ink} />
                        <Text style={[styles.oauthButtonText, { color: colors.ink }]}>
                          {t.signIn.continuingWithGitHub}
                        </Text>
                      </View>
                    ) : (
                      <View style={styles.oauthButtonRow}>
                        <Image
                          source={githubLogo}
                          style={styles.oauthLogo}
                          resizeMode="contain"
                          accessibilityIgnoresInvertColors
                        />
                        <Text style={[styles.oauthButtonText, { color: colors.ink }]}>
                          {t.signIn.continueWithGitHub}
                        </Text>
                      </View>
                    )}
                  </Pressable>

                  {appleSignInEnabled && (
                    <Pressable
                      testID="signin-oauth-apple-button"
                      accessibilityRole="button"
                      accessibilityLabel={t.signIn.continueWithApple}
                      disabled={busy}
                      onPress={() => void handleOAuthSignIn('oauth_apple')}
                      style={({ pressed }) => [
                        styles.oauthButton,
                        {
                          backgroundColor: pressed ? colors.surfaceHover : colors.surfaceControl,
                          borderColor: colors.hairlineStrong,
                          borderRadius: radii.ticket,
                          opacity: busy ? 0.7 : 1,
                        },
                      ]}
                    >
                      {activeOAuthStrategy === 'oauth_apple' ? (
                        <View style={styles.buttonRow}>
                          <ActivityIndicator size="small" color={colors.ink} />
                          <Text style={[styles.oauthButtonText, { color: colors.ink }]}>
                            {t.signIn.continuingWithApple}
                          </Text>
                        </View>
                      ) : (
                        <View style={styles.oauthButtonRow}>
                          <Image
                            source={appleLogo}
                            style={styles.oauthLogo}
                            resizeMode="contain"
                            accessibilityIgnoresInvertColors
                          />
                          <Text style={[styles.oauthButtonText, { color: colors.ink }]}>
                            {t.signIn.continueWithApple}
                          </Text>
                        </View>
                      )}
                    </Pressable>
                  )}
                </View>

                <View testID="signin-oauth-divider" style={styles.dividerRow}>
                  <View style={[styles.dividerLine, { backgroundColor: colors.hairlineStrong }]} />
                  <Text style={[styles.dividerText, { color: colors.ink500 }]}>
                    {t.signIn.orDivider}
                  </Text>
                  <View style={[styles.dividerLine, { backgroundColor: colors.hairlineStrong }]} />
                </View>

                <View style={styles.emailForm}>
                  <Text style={[styles.label, { color: colors.ink700 }]}>{t.signIn.emailLabel}</Text>
                  <TextInput
                    testID="signin-email-input"
                    accessibilityLabel={t.signIn.emailLabel}
                    value={email}
                    onChangeText={(value) => {
                      setEmail(value)
                      if (errorText) setErrorText(null)
                    }}
                    placeholder={t.signIn.emailPlaceholder}
                    placeholderTextColor={colors.inkFaint}
                    keyboardType="email-address"
                    autoCapitalize="none"
                    autoCorrect={false}
                    autoComplete="email"
                    textContentType="emailAddress"
                    returnKeyType="go"
                    editable={!busy}
                    onSubmitEditing={() => void handleSendCode()}
                    style={[
                      styles.input,
                      {
                        backgroundColor: colors.surfaceControl,
                        borderColor: colors.hairlineStrong,
                        borderRadius: radii.input,
                        color: colors.ink,
                      },
                    ]}
                  />

                  <Pressable
                    testID="signin-continue-button"
                    accessibilityRole="button"
                    disabled={busy}
                    onPress={() => void handleSendCode()}
                    style={({ pressed }) => [
                      styles.primaryButton,
                      {
                        backgroundColor: pressed ? colors.ctaPressed : colors.ctaBg,
                        borderRadius: radii.ticket,
                        opacity: busy ? 0.7 : 1,
                      },
                    ]}
                  >
                    {emailBusy ? (
                      <View style={styles.buttonRow}>
                        <ActivityIndicator size="small" color={colors.ctaFg} />
                        <Text style={[styles.primaryButtonText, { color: colors.ctaFg }]}>
                          {t.signIn.sendingCode}
                        </Text>
                      </View>
                    ) : (
                      <Text style={[styles.primaryButtonText, { color: colors.ctaFg }]}>
                        {t.signIn.continueButton}
                      </Text>
                    )}
                  </Pressable>
                </View>
              </>
            ) : (
              <View style={styles.form}>
                <Text style={[styles.label, { color: colors.ink700 }]}>{t.signIn.codeLabel}</Text>
                <TextInput
                  testID="signin-code-input"
                  accessibilityLabel={t.signIn.codeLabel}
                  value={code}
                  onChangeText={(value) => {
                    setCode(value.replace(/\s+/g, ''))
                    if (errorText) setErrorText(null)
                  }}
                  placeholder={t.signIn.codePlaceholder}
                  placeholderTextColor={colors.inkFaint}
                  keyboardType="number-pad"
                  autoComplete="one-time-code"
                  textContentType="oneTimeCode"
                  maxLength={8}
                  returnKeyType="done"
                  editable={!busy}
                  onSubmitEditing={() => void handleVerifyCode()}
                  style={[
                    styles.input,
                    styles.codeInput,
                    {
                      backgroundColor: colors.surfaceControl,
                      borderColor: colors.hairlineStrong,
                      borderRadius: radii.input,
                      color: colors.ink,
                    },
                  ]}
                />

                <Pressable
                  testID="signin-verify-button"
                  accessibilityRole="button"
                  disabled={busy}
                  onPress={() => void handleVerifyCode()}
                  style={({ pressed }) => [
                    styles.primaryButton,
                    {
                      backgroundColor: pressed ? colors.ctaPressed : colors.ctaBg,
                      borderRadius: radii.ticket,
                      opacity: busy ? 0.7 : 1,
                    },
                  ]}
                >
                  {emailBusy ? (
                    <View style={styles.buttonRow}>
                      <ActivityIndicator size="small" color={colors.ctaFg} />
                      <Text style={[styles.primaryButtonText, { color: colors.ctaFg }]}>
                        {t.signIn.verifying}
                      </Text>
                    </View>
                  ) : (
                    <Text style={[styles.primaryButtonText, { color: colors.ctaFg }]}>
                      {t.signIn.verifyButton}
                    </Text>
                  )}
                </Pressable>

                <View style={styles.secondaryActions}>
                  <Pressable
                    testID="signin-resend-button"
                    accessibilityRole="button"
                    disabled={busy}
                    onPress={() => void handleResend()}
                  >
                    <Text style={[styles.linkText, { color: colors.blue }]}>
                      {t.signIn.resendCode}
                    </Text>
                  </Pressable>
                  <Pressable
                    testID="signin-change-email-button"
                    accessibilityRole="button"
                    disabled={busy}
                    onPress={() => void resetFlow(mode)}
                  >
                    <Text style={[styles.linkText, { color: colors.ink500 }]}>
                      {t.signIn.useDifferentEmail}
                    </Text>
                  </Pressable>
                </View>
              </View>
            )}
          </View>

          {step === 'email' && (
            <View style={styles.footerRow}>
              <Text style={[styles.footerText, { color: colors.ink500 }]}>
                {mode === 'signIn' ? t.signIn.createAccountPrompt : t.signIn.signInPrompt}
              </Text>
              <Pressable
                testID="signin-toggle-mode-button"
                accessibilityRole="button"
                disabled={busy}
                onPress={() => void resetFlow(mode === 'signIn' ? 'signUp' : 'signIn')}
              >
                <Text style={[styles.linkText, { color: colors.blue }]}>
                  {mode === 'signIn' ? t.signIn.createAccountAction : t.signIn.signInAction}
                </Text>
              </Pressable>
            </View>
          )}

          {step === 'email' && (
            <Pressable
              testID="signin-look-around-button"
              accessibilityRole="link"
              accessibilityLabel={t.signIn.lookAroundAction}
              accessibilityHint={t.signIn.lookAroundHint}
              onPress={() => void handleLookAround()}
              style={({ pressed }) => [
                styles.lookAround,
                {
                  borderColor: colors.hairlineStrong,
                  borderRadius: radii.ticket,
                  backgroundColor: pressed ? colors.surfaceHover : 'transparent',
                },
              ]}
            >
              <Text style={[styles.linkText, { color: colors.blue }]}>{t.signIn.lookAroundAction}</Text>
              <Text style={[styles.lookAroundHint, { color: colors.ink500 }]}>{t.signIn.lookAroundHint}</Text>
            </Pressable>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
  },
  flex: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: 20,
    paddingVertical: 24,
  },
  brandBlock: {
    alignItems: 'center',
    gap: 10,
    marginBottom: 18,
  },
  icon: {
    width: 64,
    height: 64,
    borderRadius: 16,
    borderWidth: 1,
  },
  card: {
    width: '100%',
    maxWidth: 420,
    alignSelf: 'center',
    borderWidth: 1,
    padding: 20,
  },
  title: {
    fontSize: 20,
    fontWeight: '700',
    letterSpacing: -0.3,
  },
  subtitle: {
    marginTop: 6,
    fontSize: 14.5,
    lineHeight: 21,
  },
  banner: {
    marginTop: 14,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  bannerText: {
    fontSize: 13.5,
    lineHeight: 19,
  },
  oauthSection: {
    marginTop: 18,
    gap: 10,
  },
  oauthButton: {
    height: 46,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  oauthButtonRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  oauthLogo: {
    width: 18,
    height: 18,
  },
  oauthButtonText: {
    fontSize: 15,
    fontWeight: '600',
  },
  dividerRow: {
    marginTop: 16,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  dividerLine: {
    flex: 1,
    height: StyleSheet.hairlineWidth,
  },
  dividerText: {
    fontSize: 12.5,
    fontWeight: '500',
  },
  emailForm: {
    marginTop: 14,
    gap: 10,
  },
  form: {
    marginTop: 18,
    gap: 10,
  },
  label: {
    fontSize: 13.5,
    fontWeight: '600',
  },
  input: {
    height: 46,
    borderWidth: 1,
    paddingHorizontal: 12,
    fontSize: 15.5,
  },
  codeInput: {
    fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' }),
    letterSpacing: 4,
    fontSize: 18,
  },
  primaryButton: {
    marginTop: 6,
    height: 46,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  buttonRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  primaryButtonText: {
    fontSize: 15,
    fontWeight: '600',
  },
  secondaryActions: {
    marginTop: 8,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
  },
  linkText: {
    fontSize: 14,
    fontWeight: '600',
  },
  footerRow: {
    marginTop: 20,
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 6,
  },
  footerText: {
    fontSize: 14,
  },
  lookAround: {
    marginTop: 14,
    width: '100%',
    maxWidth: 420,
    alignSelf: 'center',
    alignItems: 'center',
    borderWidth: 1,
    borderStyle: 'dashed',
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 3,
  },
  lookAroundHint: {
    fontSize: 13,
    textAlign: 'center',
  },
})
