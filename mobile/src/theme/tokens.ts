// Loop Now design tokens mirrored from web/src/styles/skins/mono.css (light and dark).

export type ThemeMode = 'light' | 'dark'

export interface ThemeColors {
  surfaceCanvas: string
  surfaceSubtle: string
  surfaceElevated: string
  surfaceControl: string
  surfaceHover: string
  surfaceActive: string
  headerBg: string
  headerBorder: string
  hairline: string
  hairlineStrong: string
  ink: string
  ink700: string
  ink500: string
  inkFaint: string
  ctaBg: string
  ctaFg: string
  ctaPressed: string
  blue: string
  green: string
  greenText: string
  red: string
  redText: string
  tintBlue: string
  tintGreen: string
  tintRed: string
  tintYellow: string
  errorField: string
  brandPrimary: string
  brandAccent: string
  scrim: string
}

export interface ThemeTokens {
  mode: ThemeMode
  colors: ThemeColors
  radii: {
    stamp: number
    ticket: number
    input: number
    card: number
    panel: number
    dialog: number
    pill: number
  }
  spacing: {
    xs: number
    sm: number
    md: number
    lg: number
    xl: number
  }
}

const SHARED_RADII: ThemeTokens['radii'] = {
  stamp: 5,
  ticket: 6,
  input: 6,
  card: 10,
  panel: 12,
  dialog: 12,
  pill: 9999,
}

const SHARED_SPACING: ThemeTokens['spacing'] = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
}

export const LIGHT_COLORS: ThemeColors = {
  surfaceCanvas: '#FAFAFA',
  surfaceSubtle: '#F3F4F6',
  surfaceElevated: '#FFFFFF',
  surfaceControl: '#FFFFFF',
  surfaceHover: '#ECEEF2',
  surfaceActive: '#E8F1FE',
  headerBg: '#FAFAFA',
  headerBorder: 'rgba(0, 0, 0, 0.08)',
  hairline: 'rgba(0, 0, 0, 0.08)',
  hairlineStrong: 'rgba(0, 0, 0, 0.14)',
  ink: '#171717',
  ink700: '#404652',
  ink500: '#59606D',
  inkFaint: '#9CA3AF',
  ctaBg: '#0066DB',
  ctaFg: '#FFFFFF',
  ctaPressed: '#0055BA',
  blue: '#0066DB',
  green: '#0D9488',
  greenText: '#0F766E',
  red: '#DC2626',
  redText: '#B91C1C',
  tintBlue: '#EDF5FF',
  tintGreen: '#ECFDF5',
  tintRed: '#FEF2F2',
  tintYellow: '#FFFBEB',
  errorField: '#FEF2F2',
  brandPrimary: '#171717',
  brandAccent: '#8C7448',
  scrim: 'rgba(0, 0, 0, 0.42)',
}

export const DARK_COLORS: ThemeColors = {
  surfaceCanvas: '#000000',
  surfaceSubtle: '#111216',
  surfaceElevated: '#0B0C0F',
  surfaceControl: '#111216',
  surfaceHover: '#191B21',
  surfaceActive: '#10213A',
  headerBg: '#08090B',
  headerBorder: 'rgba(255, 255, 255, 0.09)',
  hairline: 'rgba(255, 255, 255, 0.09)',
  hairlineStrong: 'rgba(255, 255, 255, 0.16)',
  ink: '#EDEDED',
  ink700: '#B4BAC6',
  ink500: '#8F98A8',
  inkFaint: '#6B7280',
  ctaBg: '#0068E1',
  ctaFg: '#FFFFFF',
  ctaPressed: '#1D7CF2',
  blue: '#52A8FF',
  green: '#2DD4BF',
  greenText: '#5EEAD4',
  red: '#C81E1E',
  redText: '#F87171',
  tintBlue: '#0E1F38',
  tintGreen: '#06281B',
  tintRed: '#2E1012',
  tintYellow: '#2B1F06',
  errorField: '#2E1012',
  brandPrimary: '#F8FAFC',
  brandAccent: '#DFC99B',
  scrim: 'rgba(0, 0, 0, 0.72)',
}

export function resolveTheme(scheme: 'light' | 'dark' | null | undefined): ThemeTokens {
  const mode: ThemeMode = scheme === 'dark' ? 'dark' : 'light'
  return {
    mode,
    colors: mode === 'dark' ? DARK_COLORS : LIGHT_COLORS,
    radii: SHARED_RADII,
    spacing: SHARED_SPACING,
  }
}
