import { useMemo } from 'react'
import { useColorScheme } from 'react-native'
import { resolveTheme, type ThemeTokens } from './tokens'

export function useTheme(): ThemeTokens {
  const scheme = useColorScheme()
  return useMemo(() => resolveTheme(scheme), [scheme])
}
