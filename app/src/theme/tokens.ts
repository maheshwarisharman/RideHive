/**
 * RideHive Design Tokens
 * RideHive campus palette: warm paper, deep pine, and a punchy lime accent.
 * Solid colors only; gradients are intentionally avoided.
 */

export const colors = {
  background: '#F4F3ED',
  surface: '#FFFFFF',
  border: '#E3E3D9',
  divider: '#E8E8DF',
  textPrimary: '#172B2A',
  textSecondary: '#647270',
  textDisabled: '#9BA6A1',
  primaryAction: '#D8F36A',
  primaryActionText: '#183B39',
  info: '#2D7772',
  success: '#34765C',
  warning: '#E4A93D',
  error: '#C84E42',
  pine: '#183B39',
  lime: '#D8F36A',
  mint: '#E7F0E8',
  peach: '#F5E4D9',
  white: '#FFFFFF',
  black: '#172B2A',
  overlay: 'rgba(0, 0, 0, 0.4)',
} as const;

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  '3xl': 32,
  '4xl': 40,
  '5xl': 48,
  '6xl': 64,
} as const;

export const radii = {
  sm: 10, // Inputs, chips
  md: 18, // Cards, buttons
  lg: 24, // Bottom sheets, modals
  full: 9999, // Circular avatars & status dots
} as const;

export const typography = {
  display: {
    fontFamily: 'Inter_700Bold',
    fontSize: 32,
    lineHeight: 38,
    fontWeight: '700' as const,
  },
  title: {
    fontFamily: 'Inter_600SemiBold',
    fontSize: 24,
    lineHeight: 30,
    fontWeight: '600' as const,
  },
  heading: {
    fontFamily: 'Inter_600SemiBold',
    fontSize: 18,
    lineHeight: 24,
    fontWeight: '600' as const,
  },
  body: {
    fontFamily: 'Inter_400Regular',
    fontSize: 16,
    lineHeight: 22,
    fontWeight: '400' as const,
  },
  bodyMedium: {
    fontFamily: 'Inter_500Medium',
    fontSize: 16,
    lineHeight: 22,
    fontWeight: '500' as const,
  },
  caption: {
    fontFamily: 'Inter_500Medium',
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '500' as const,
  },
  captionRegular: {
    fontFamily: 'Inter_400Regular',
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '400' as const,
  },
  tabular: {
    fontVariant: ['tabular-nums'] as ['tabular-nums'],
  },
} as const;

export const motion = {
  durationFast: 150,
  durationNormal: 200,
  durationSlow: 250,
} as const;
