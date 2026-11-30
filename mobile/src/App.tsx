import { useEffect } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { StatusBar } from 'expo-status-bar'
import * as SystemUI from 'expo-system-ui'
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context'
import { ClerkProvider } from '@clerk/expo'
import { tokenCache } from '@clerk/expo/token-cache'
import { getClerkPublishableKey } from './config/env'
import { useI18n } from './i18n'
import { AppShell } from './screens/AppShell'
import { useTheme } from './theme/useTheme'

function MissingConfigScreen() {
  const { colors, radii } = useTheme()
  const { t } = useI18n()
  return (
    <SafeAreaView style={[styles.centered, { backgroundColor: colors.surfaceCanvas }]}>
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
        <Text style={[styles.title, { color: colors.ink }]}>{t.app.configMissingTitle}</Text>
        <Text style={[styles.body, { color: colors.ink700 }]}>{t.app.configMissingBody}</Text>
      </View>
    </SafeAreaView>
  )
}

function RootFrame() {
  const { colors, mode } = useTheme()
  const publishableKey = getClerkPublishableKey()

  useEffect(() => {
    void SystemUI.setBackgroundColorAsync(colors.surfaceCanvas).catch(() => {})
  }, [colors.surfaceCanvas])

  return (
    <>
      <StatusBar style={mode === 'dark' ? 'light' : 'dark'} />
      {!publishableKey ? (
        <MissingConfigScreen />
      ) : (
        <ClerkProvider publishableKey={publishableKey} tokenCache={tokenCache}>
          <AppShell />
        </ClerkProvider>
      )}
    </>
  )
}

export default function App() {
  return (
    <SafeAreaProvider>
      <RootFrame />
    </SafeAreaProvider>
  )
}

const styles = StyleSheet.create({
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  card: {
    width: '100%',
    maxWidth: 380,
    borderWidth: 1,
    padding: 20,
    gap: 10,
  },
  title: {
    fontSize: 18,
    fontWeight: '700',
  },
  body: {
    fontSize: 14.5,
    lineHeight: 21,
  },
})
// Throwaway comment for a CI check of task/ci-changed-parts; never merged.
