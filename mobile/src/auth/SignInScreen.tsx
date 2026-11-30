import { useState } from 'react'
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useSignIn, useSignUp } from '@clerk/expo'
import { BrandWordmark } from '../components/BrandWordmark'
import { useI18n, type Messages } from '../i18n'
import { useTheme } from '../theme/useTheme'

interface ClerkLikeError {
  code?: string
  message?: string
  longMessage?: string
  errors?: Array<{ code?: string; message?: string; longMessage?: string }>
}

function describeClerkError(error: unknown, t: Messages): string {
  if (!error) return t.signIn.genericError
  const err = error as ClerkLikeError
  const first = Array.isArray(err.errors) && err.errors.length > 0 ? err.errors[0] : err
  const code = (first?.code ?? err.code ?? '').toLowerCase()
  const message = first?.longMessage ?? first?.message ?? err.longMessage ?? err.message ?? ''
  if (
    code.includes('native_api') ||
    message.toLowerCase().includes('native api') ||
    message.toLowerCase().includes('native_api')
  ) {
    return t.signIn.nativeApiDisabled
  }
  return message.trim() || t.signIn.genericError
}

export interface SignInScreenProps {
  sessionExpired?: boolean
}

export function SignInScreen({ sessionExpired = false }: SignInScreenProps) {
  const { colors, radii } = useTheme()
  const { t } = useI18n()
  const { signIn, fetchStatus: signInStatus } = useSignIn()
  const { signUp, fetchStatus: signUpStatus } = useSignUp()

  const [mode, setMode] = useState<'signIn' | 'signUp'>('signIn')
  const [step, setStep] = useState<'email' | 'code'>('email')
  const [mfaStep, setMfaStep] = useState(false)
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [errorText, setErrorText] = useState<string | null>(null)
  const [infoText, setInfoText] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const busy = submitting || signInStatus === 'fetching' || signUpStatus === 'fetching'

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

  const handleSendCode = async () => {
    const trimmedEmail = email.trim()
    if (!trimmedEmail) {
      setErrorText(t.signIn.emailRequired)
      return
    }
    setErrorText(null)
    setInfoText(null)
    setSubmitting(true)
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
      setSubmitting(false)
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
    setSubmitting(true)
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
      setSubmitting(false)
    }
  }

  const handleResend = async () => {
    if (busy) return
    setErrorText(null)
    setInfoText(null)
    setSubmitting(true)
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
      setSubmitting(false)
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
              // eslint-disable-next-line @typescript-eslint/no-require-imports
              source={require('../../assets/icon.png')}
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
              <View style={styles.form}>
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
                  {busy ? (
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
                  {busy ? (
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
})
