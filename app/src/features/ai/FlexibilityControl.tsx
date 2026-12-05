import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { formatTimeOnly } from '../../lib/formatters';
import { colors, radii, spacing, typography } from '../../theme/tokens';
import { aiStrings } from './strings';

export type FlexibilityOption = 0 | 15 | 30 | 45;

const FLEXIBILITY_OPTIONS: { label: string; value: FlexibilityOption }[] = [
  { label: aiStrings.flexibilityExact, value: 0 },
  { label: '± 15 min', value: 15 },
  { label: '± 30 min', value: 30 },
  { label: '± 45 min', value: 45 },
];

export interface FlexibilityControlProps {
  value: FlexibilityOption;
  preferredDeparture: Date;
  onChange: (value: FlexibilityOption) => void;
}

export function computeDepartureWindow(
  preferred: Date,
  flexMinutes: FlexibilityOption
): { earliest: Date; latest: Date } {
  const offsetMs = flexMinutes * 60 * 1000;
  return {
    earliest: new Date(preferred.getTime() - offsetMs),
    latest: new Date(preferred.getTime() + offsetMs),
  };
}

export const FlexibilityControl: React.FC<FlexibilityControlProps> = ({
  value,
  preferredDeparture,
  onChange,
}) => {
  const { earliest, latest } = computeDepartureWindow(preferredDeparture, value);

  return (
    <View style={styles.container}>
      <Text style={styles.label}>{aiStrings.flexibilityLabel}</Text>
      <View style={styles.row} accessibilityRole="radiogroup" accessibilityLabel={aiStrings.flexibilityLabel}>
        {FLEXIBILITY_OPTIONS.map((opt) => {
          const selected = value === opt.value;
          return (
            <TouchableOpacity
              key={opt.value}
              activeOpacity={0.8}
              onPress={() => onChange(opt.value)}
              style={[styles.option, selected && styles.optionSelected]}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
              accessibilityLabel={opt.label}
            >
              <Text style={[styles.optionText, selected && styles.optionTextSelected]}>
                {opt.label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>
      <Text style={styles.windowHint}>
        {aiStrings.flexibilityWindowHint(formatTimeOnly(earliest), formatTimeOnly(latest))}
      </Text>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    marginTop: spacing.md,
  },
  label: {
    ...typography.caption,
    color: colors.textSecondary,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginBottom: spacing.sm,
  },
  row: {
    flexDirection: 'row',
    gap: spacing.xs,
  },
  option: {
    flex: 1,
    minHeight: 44,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.xs,
  },
  optionSelected: {
    backgroundColor: colors.pine,
    borderColor: colors.pine,
  },
  optionText: {
    ...typography.caption,
    color: colors.textPrimary,
  },
  optionTextSelected: {
    color: colors.white,
    fontWeight: '600',
  },
  windowHint: {
    ...typography.captionRegular,
    color: colors.textSecondary,
    marginTop: spacing.sm,
  },
});
