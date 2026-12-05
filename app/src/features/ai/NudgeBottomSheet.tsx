import React, { useState } from 'react';
import { Modal, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { ArrowRight, Info, X } from 'lucide-react-native';
import { Button, Card } from '../../components/ui';
import { colors, radii, spacing, typography } from '../../theme/tokens';
import { AcceptNudgeResult, NudgeRecord } from './aiService';
import { renderNudgeCopy } from './nudgeTemplates';
import { aiStrings } from './strings';

export interface NudgeBottomSheetProps {
  visible: boolean;
  nudge: NudgeRecord | null;
  onClose: () => void;
  onAccept: (nudge: NudgeRecord) => Promise<AcceptNudgeResult>;
  onDismiss: (nudge: NudgeRecord, suppressRoute: boolean) => Promise<void>;
}

export const NudgeBottomSheet: React.FC<NudgeBottomSheetProps> = ({
  visible,
  nudge,
  onClose,
  onAccept,
  onDismiss,
}) => {
  const [submitting, setSubmitting] = useState(false);
  const [staleResult, setStaleResult] = useState<AcceptNudgeResult | null>(null);

  if (!nudge) return null;

  const effectivePayload =
    staleResult?.refreshed && nudge.payload
      ? {
          ...nudge.payload,
          to: {
            ...nudge.payload.to,
            group_size: staleResult.refreshed.total_seats - (staleResult.refreshed.total_seats - staleResult.refreshed.seats_taken),
            share_inr: staleResult.refreshed.share_inr,
          },
          saving_inr: staleResult.refreshed.saving_inr,
        }
      : nudge.payload;

  const copy = renderNudgeCopy(effectivePayload);

  const handleAcceptPress = async () => {
    setSubmitting(true);
    const res = await onAccept(nudge);
    setSubmitting(false);
    if (res.status === 'accepted') {
      setStaleResult(null);
      onClose();
    } else {
      setStaleResult(res);
    }
  };

  const handleDismiss = async (suppressRoute: boolean) => {
    setSubmitting(true);
    await onDismiss(nudge, suppressRoute);
    setSubmitting(false);
    setStaleResult(null);
    onClose();
  };

  const acceptLabel =
    nudge.type === 'shift_departure' ? aiStrings.nudgeAccept : aiStrings.nudgeAcceptJoin;

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <View style={styles.sheet}>
          <View style={styles.header}>
            <View style={styles.headerBadge}>
              <Text style={styles.headerBadgeText}>{copy.savingBadge}</Text>
            </View>
            <TouchableOpacity
              onPress={onClose}
              style={styles.closeBtn}
              accessibilityRole="button"
              accessibilityLabel="Close nudge sheet"
            >
              <X size={20} color={colors.textSecondary} />
            </TouchableOpacity>
          </View>

          <Text style={styles.headline}>{copy.headline}</Text>
          <Text style={styles.body}>{copy.body}</Text>

          {staleResult && (
            <Card variant="flat" style={styles.staleBanner}>
              <Text style={styles.staleTitle}>{aiStrings.nudgeStaleTitle}</Text>
              <Text style={styles.staleBody}>
                {staleResult.refreshed
                  ? `Updated estimate: ~₹${staleResult.refreshed.share_inr} (${staleResult.refreshed.seats_taken} of ${staleResult.refreshed.total_seats} seats filled).`
                  : 'This pool option is no longer available at the previous terms.'}
              </Text>
            </Card>
          )}

          {/* Before -> After comparison */}
          <Card variant="outlined" style={styles.compareCard}>
            <View style={styles.compareCol}>
              <Text style={styles.compareLabel}>Current</Text>
              <Text style={styles.compareValue}>{copy.beforeSummary}</Text>
            </View>
            <ArrowRight size={18} color={colors.textSecondary} style={styles.compareArrow} />
            <View style={styles.compareCol}>
              <Text style={styles.compareLabel}>With this pool</Text>
              <Text style={[styles.compareValue, styles.compareHighlight]}>{copy.afterSummary}</Text>
            </View>
          </Card>

          <Text style={styles.detourText}>{copy.detourNote}</Text>

          <View style={styles.estimateRow}>
            <Info size={14} color={colors.textSecondary} style={{ marginRight: spacing.xs }} />
            <Text style={styles.estimateText}>{aiStrings.nudgeEstimatesNote}</Text>
          </View>

          <View style={styles.actions}>
            {(!staleResult || Boolean(staleResult.refreshed)) && (
              <Button
                title={acceptLabel}
                onPress={handleAcceptPress}
                loading={submitting}
                style={styles.primaryBtn}
              />
            )}
            <Button
              title={aiStrings.nudgeNotNow}
              variant="secondary"
              onPress={() => handleDismiss(false)}
              disabled={submitting}
              style={styles.secondaryBtn}
            />
            <TouchableOpacity
              onPress={() => handleDismiss(true)}
              disabled={submitting}
              style={styles.suppressBtn}
              accessibilityRole="button"
              accessibilityLabel={aiStrings.nudgeSuppressRoute}
            >
              <Text style={styles.suppressText}>{aiStrings.nudgeSuppressRoute}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: colors.overlay,
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radii.lg,
    borderTopRightRadius: radii.lg,
    padding: spacing.xl,
    paddingBottom: spacing['3xl'],
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: spacing.md,
  },
  headerBadge: {
    backgroundColor: colors.mint,
    borderRadius: radii.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
  },
  headerBadgeText: {
    ...typography.caption,
    color: colors.success,
    fontWeight: '700',
  },
  closeBtn: {
    minWidth: 44,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headline: {
    ...typography.title,
    color: colors.textPrimary,
    marginBottom: spacing.xs,
  },
  body: {
    ...typography.body,
    color: colors.textSecondary,
    marginBottom: spacing.md,
  },
  staleBanner: {
    backgroundColor: colors.peach,
    borderColor: colors.warning,
    marginBottom: spacing.md,
  },
  staleTitle: {
    ...typography.caption,
    color: colors.textPrimary,
    fontWeight: '700',
  },
  staleBody: {
    ...typography.captionRegular,
    color: colors.textPrimary,
    marginTop: 2,
  },
  compareCard: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: spacing.md,
    marginBottom: spacing.sm,
  },
  compareCol: {
    flex: 1,
  },
  compareArrow: {
    marginHorizontal: spacing.sm,
  },
  compareLabel: {
    ...typography.caption,
    color: colors.textSecondary,
    textTransform: 'uppercase',
    fontSize: 11,
    marginBottom: 2,
  },
  compareValue: {
    ...typography.caption,
    ...typography.tabular,
    color: colors.textPrimary,
  },
  compareHighlight: {
    color: colors.success,
    fontWeight: '700',
  },
  detourText: {
    ...typography.caption,
    color: colors.textPrimary,
    marginBottom: spacing.xs,
  },
  estimateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: spacing.lg,
  },
  estimateText: {
    ...typography.captionRegular,
    color: colors.textSecondary,
    flex: 1,
    fontSize: 12,
  },
  actions: {
    gap: spacing.sm,
  },
  primaryBtn: {
    minHeight: 48,
  },
  secondaryBtn: {
    minHeight: 48,
  },
  suppressBtn: {
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  suppressText: {
    ...typography.caption,
    color: colors.textSecondary,
    textDecorationLine: 'underline',
  },
});
