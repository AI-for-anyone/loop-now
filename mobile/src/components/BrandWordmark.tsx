import { StyleSheet, Text, View } from 'react-native'
import { useI18n } from '../i18n'
import { useTheme } from '../theme/useTheme'

export function BrandWordmark({ size = 'md' }: { size?: 'md' | 'lg' }) {
  const { colors } = useTheme()
  const { t } = useI18n()
  const fontSize = size === 'lg' ? 24 : 18

  return (
    <View style={styles.row} accessibilityRole="header">
      <Text style={[styles.word, { fontSize, color: colors.brandPrimary }]}>
        {t.app.brandFirst}
      </Text>
      <Text style={[styles.word, { fontSize, color: colors.brandAccent }]}>
        {' '}
        {t.app.brandSecond}
      </Text>
    </View>
  )
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'baseline',
  },
  word: {
    fontWeight: '800',
    letterSpacing: -0.5,
  },
})
