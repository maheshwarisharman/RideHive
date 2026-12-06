import React from 'react';
import { ActivityIndicator, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Card, ErrorState, SeatIndicator, Skeleton, StatusBadge } from '../../components/ui';
import { formatPaise, formatRideTime } from '../../lib/formatters';
import { colors, radii, spacing, typography } from '../../theme/tokens';
import { SuggestedPoolCardItem } from './aiService';
import { aiStrings } from './strings';

export interface SuggestedPoolsSectionProps {
  pools: SuggestedPoolCardItem[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onSelectPool: (poolId: string) => void;
  refreshingDemo: boolean;
  demoRefreshMessage: string | null;
  onRefreshDemo: () => void;
}

export const SuggestedPoolsSection: React.FC<SuggestedPoolsSectionProps> = ({
  pools,
  loading,
  error,
  onRetry,
  onSelectPool,
  refreshingDemo,
  demoRefreshMessage,
  onRefreshDemo,
}) => {
  return (
    <View style={styles.section}>
      <View style={styles.sectionHeading}>
        <Text style={styles.sectionTitle}>{aiStrings.suggestedSectionTitle}</Text>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Refresh AI suggestions"
          disabled={refreshingDemo}
          onPress={onRefreshDemo}
          style={styles.refreshButton}
        >
          {refreshingDemo ? (
            <ActivityIndicator size="small" color={colors.info} />
          ) : (
            <Text style={styles.refreshButtonText}>Refresh AI</Text>
          )}
        </TouchableOpacity>
      </View>
      {demoRefreshMessage ? <Text style={styles.refreshMessage}>{demoRefreshMessage}</Text> : null}

      {loading ? (
        <View testID="suggested-skeleton">
          <Card variant="outlined" style={styles.skeletonCard}>
            <Skeleton width="65%" height={18} style={{ marginBottom: spacing.sm }} />
            <Skeleton width="45%" height={14} style={{ marginBottom: spacing.md }} />
            <Skeleton width="80%" height={14} />
          </Card>
        </View>
      ) : error ? (
        <ErrorState title={aiStrings.suggestedErrorTitle} message={error} onRetry={onRetry} />
      ) : pools.length === 0 ? (
        <Card variant="flat" style={styles.emptyCard}>
          <Text style={styles.emptyTitle}>{aiStrings.suggestedEmptyTitle}</Text>
          <Text style={styles.emptyBody}>{aiStrings.suggestedEmptyBody}</Text>
        </Card>
      ) : (
        <View>
          {pools.map((pool) => {
            const isSuggested =
              pool.originKind === 'system_suggested' || pool.status === 'suggested';
            return (
              <Card
                key={pool.id}
                variant="outlined"
                style={styles.card}
                onPress={() => onSelectPool(pool.id)}
              >
                <View style={styles.badgeRow}>
                  {isSuggested && (
                    <View style={styles.suggestedTag}>
                      <Text style={styles.suggestedTagText}>{aiStrings.suggestedTag}</Text>
                    </View>
                  )}
                  {pool.womenOnly && (
                    <View style={styles.womenOnlyTag}>
                      <Text style={styles.womenOnlyTagText}>{aiStrings.womenOnlyBadge}</Text>
                    </View>
                  )}
                  <StatusBadge
                    status={pool.status === 'suggested' ? 'pending' : 'open'}
                    label={pool.status === 'suggested' ? aiStrings.suggestedTag : 'Open'}
                  />
                </View>

                <Text style={styles.destination} numberOfLines={1}>
                  {pool.headline || pool.destinationName}
                </Text>
                <Text style={styles.routeText} numberOfLines={1}>
                  {pool.originName} → {pool.destinationName}
                </Text>
                <Text style={styles.windowText}>
                  {pool.windowStart && pool.windowEnd
                    ? `${formatRideTime(pool.windowStart)} – ${formatRideTime(pool.windowEnd)}`
                    : `Departs around ${formatRideTime(pool.departsAt)}`}
                </Text>
                {pool.matchReason ? (
                  <Text style={styles.reasonText}>{pool.matchReason}</Text>
                ) : null}

                <View style={styles.footer}>
                  <View>
                    <SeatIndicator totalSeats={pool.totalSeats} seatsTaken={pool.seatsTaken} />
                    <Text style={styles.memberText}>
                      {aiStrings.memberCountLabel(pool.seatsTaken, pool.totalSeats)} ·{' '}
                      {aiStrings.seatsLeftLabel(pool.seatsLeft)}
                    </Text>
                  </View>
                  <View style={styles.fareCol}>
                    <Text style={styles.fareText}>~{formatPaise(pool.estimatedSharePaise)}</Text>
                    <Text style={styles.estimateLabel}>per rider ({aiStrings.estimateSuffix})</Text>
                  </View>
                </View>
              </Card>
            );
          })}
        </View>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  section: {
    marginBottom: spacing.xl,
  },
  sectionTitle: {
    ...typography.heading,
    color: colors.textPrimary,
  },
  sectionHeading: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: spacing.md,
  },
  refreshButton: {
    minHeight: 36,
    minWidth: 82,
    paddingHorizontal: spacing.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  refreshButtonText: {
    ...typography.caption,
    color: colors.info,
    fontWeight: '600',
  },
  refreshMessage: {
    ...typography.captionRegular,
    color: colors.textSecondary,
    marginBottom: spacing.sm,
  },
  skeletonCard: {
    padding: spacing.md,
  },
  emptyCard: {
    padding: spacing.md,
  },
  emptyTitle: {
    ...typography.bodyMedium,
    color: colors.textPrimary,
  },
  emptyBody: {
    ...typography.captionRegular,
    color: colors.textSecondary,
    marginTop: 4,
  },
  card: {
    padding: spacing.md,
    marginBottom: spacing.sm,
  },
  badgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    marginBottom: spacing.xs,
  },
  suggestedTag: {
    backgroundColor: colors.mint,
    borderRadius: radii.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: 3,
  },
  suggestedTagText: {
    ...typography.caption,
    color: colors.info,
    fontSize: 11,
    fontWeight: '600',
  },
  womenOnlyTag: {
    backgroundColor: colors.peach,
    borderRadius: radii.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: 3,
  },
  womenOnlyTagText: {
    ...typography.caption,
    color: colors.textPrimary,
    fontSize: 11,
    fontWeight: '600',
  },
  destination: {
    ...typography.heading,
    color: colors.textPrimary,
  },
  routeText: {
    ...typography.captionRegular,
    color: colors.textSecondary,
    marginTop: 2,
  },
  windowText: {
    ...typography.captionRegular,
    color: colors.textSecondary,
    marginTop: 2,
  },
  reasonText: {
    ...typography.captionRegular,
    color: colors.info,
    marginTop: 4,
  },
  footer: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-end',
    marginTop: spacing.sm,
    paddingTop: spacing.xs,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  memberText: {
    ...typography.captionRegular,
    color: colors.textSecondary,
    fontSize: 12,
    marginTop: 2,
  },
  fareCol: {
    alignItems: 'flex-end',
  },
  fareText: {
    ...typography.heading,
    ...typography.tabular,
    color: colors.success,
  },
  estimateLabel: {
    ...typography.captionRegular,
    fontSize: 11,
    color: colors.textSecondary,
  },
});
