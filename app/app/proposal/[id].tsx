import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Clock, Shield, Users } from 'lucide-react-native';
import { Button, Card, ErrorState, ScreenHeader, Toast } from '../../src/components/ui';
import { aiService, ProposalDetail } from '../../src/features/ai/aiService';
import { aiStrings } from '../../src/features/ai/strings';
import { useAuthStore } from '../../src/features/auth/authStore';
import { formatPaise, formatRideTime } from '../../src/lib/formatters';
import { colors, radii, spacing, typography } from '../../src/theme/tokens';

export function formatCountdownSeconds(secondsLeft: number): string {
  if (secondsLeft <= 0) return 'Expired';
  const mins = Math.floor(secondsLeft / 60);
  const secs = secondsLeft % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export default function ProposalScreen() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const user = useAuthStore((state) => state.user);

  const [proposal, setProposal] = useState<ProposalDetail | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [secondsLeft, setSecondsLeft] = useState<number>(0);

  const loadProposal = useCallback(async () => {
    if (!id || !user?.id) {
      setLoading(false);
      return;
    }
    setLoading(true);
    const detail = await aiService.fetchProposalDetail(id, user.id);
    setProposal(detail);
    if (detail?.proposalExpiresAt) {
      const diff = Math.max(
        0,
        Math.floor((new Date(detail.proposalExpiresAt).getTime() - Date.now()) / 1000)
      );
      setSecondsLeft(diff);
    }
    setLoading(false);
  }, [id, user?.id]);

  useEffect(() => {
    loadProposal();
  }, [loadProposal]);

  useEffect(() => {
    if (!proposal?.proposalExpiresAt) return;
    const targetMs = new Date(proposal.proposalExpiresAt).getTime();
    const timer = setInterval(() => {
      const rem = Math.max(0, Math.floor((targetMs - Date.now()) / 1000));
      setSecondsLeft(rem);
    }, 1000);
    return () => clearInterval(timer);
  }, [proposal?.proposalExpiresAt]);

  const handleRespond = async (accept: boolean) => {
    if (!proposal) return;
    setSubmitting(true);
    setErrorMsg(null);
    const res = await aiService.respondToProposal(proposal.poolId, accept);
    setSubmitting(false);

    if (!res.success) {
      setErrorMsg(res.error || 'Could not update proposal.');
      return;
    }
    if (accept) {
      router.replace({ pathname: '/pool/[id]', params: { id: proposal.poolId } });
    } else {
      router.replace('/(tabs)/home');
    }
  };

  if (loading) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <ScreenHeader title={aiStrings.proposalTitle} showBack />
        <View style={styles.center}>
          <ActivityIndicator size="large" color={colors.pine} />
        </View>
      </SafeAreaView>
    );
  }

  if (!proposal) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <ScreenHeader title={aiStrings.proposalTitle} showBack />
        <View style={styles.center}>
          <ErrorState
            title="Proposal unavailable"
            message="This pool proposal could not be found."
            onRetry={loadProposal}
          />
        </View>
      </SafeAreaView>
    );
  }

  const isExpired =
    proposal.poolStatus === 'expired' ||
    (Boolean(proposal.proposalExpiresAt) && secondsLeft <= 0);
  const savingPaise = Math.max(0, proposal.mySoloFareEstimatePaise - proposal.myShareEstimatePaise);

  return (
    <SafeAreaView style={styles.safeArea}>
      <ScreenHeader title={aiStrings.proposalTitle} showBack />
      <ScrollView contentContainerStyle={styles.content}>
        {errorMsg && <Toast message={errorMsg} type="error" style={{ marginBottom: spacing.md }} />}

        <View style={styles.countdownBanner}>
          <Clock size={16} color={isExpired ? colors.error : colors.info} />
          <Text style={[styles.countdownText, isExpired && styles.countdownExpired]}>
            {isExpired
              ? aiStrings.proposalExpiredTitle
              : `Expires in ${formatCountdownSeconds(secondsLeft)}`}
          </Text>
        </View>

        <Card variant="outlined" style={styles.card}>
          {proposal.womenOnly && (
            <View style={styles.womenOnlyBadge}>
              <Shield size={14} color={colors.textPrimary} style={{ marginRight: 4 }} />
              <Text style={styles.womenOnlyText}>{aiStrings.womenOnlyBadge}</Text>
            </View>
          )}

          <Text style={styles.routeLabel}>Route</Text>
          <Text style={styles.destination}>{proposal.destinationName}</Text>
          <Text style={styles.origin}>From {proposal.originName}</Text>

          <View style={styles.divider} />

          <View style={styles.metricRow}>
            <Text style={styles.metricLabel}>Departure</Text>
            <Text style={styles.metricValue}>{formatRideTime(proposal.departsAt)}</Text>
          </View>
          <View style={styles.metricRow}>
            <Text style={styles.metricLabel}>Group size</Text>
            <View style={styles.inlineIcon}>
              <Users size={15} color={colors.textPrimary} style={{ marginRight: 4 }} />
              <Text style={styles.metricValue}>
                {proposal.invitedCount} riders ({proposal.seatsTaken} accepted)
              </Text>
            </View>
          </View>
          <View style={styles.metricRow}>
            <Text style={styles.metricLabel}>Your detour</Text>
            <Text style={styles.metricValue}>~{proposal.myDetourMinutes} min</Text>
          </View>
          <View style={styles.metricRow}>
            <Text style={styles.metricLabel}>Estimated share</Text>
            <Text style={[styles.metricValue, styles.shareText]}>
              about {formatPaise(proposal.myShareEstimatePaise)} ({aiStrings.estimateSuffix})
            </Text>
          </View>
          {savingPaise > 0 && (
            <View style={styles.metricRow}>
              <Text style={styles.metricLabel}>Estimated saving</Text>
              <Text style={[styles.metricValue, styles.shareText]}>
                Save about {formatPaise(savingPaise)} vs solo
              </Text>
            </View>
          )}
        </Card>

        <View style={styles.actions}>
          <Button
            title={aiStrings.proposalAccept}
            onPress={() => handleRespond(true)}
            loading={submitting}
            disabled={isExpired}
          />
          <Button
            title={aiStrings.proposalDecline}
            variant="secondary"
            onPress={() => handleRespond(false)}
            disabled={submitting}
          />
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.background,
  },
  center: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: spacing.lg,
  },
  content: {
    padding: spacing.lg,
    paddingBottom: spacing['4xl'],
  },
  countdownBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.mint,
    borderRadius: radii.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    marginBottom: spacing.md,
    gap: spacing.xs,
  },
  countdownText: {
    ...typography.caption,
    ...typography.tabular,
    color: colors.info,
    fontWeight: '600',
  },
  countdownExpired: {
    color: colors.error,
  },
  card: {
    padding: spacing.lg,
    marginBottom: spacing.xl,
  },
  womenOnlyBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    backgroundColor: colors.peach,
    borderRadius: radii.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: 3,
    marginBottom: spacing.sm,
  },
  womenOnlyText: {
    ...typography.caption,
    color: colors.textPrimary,
    fontSize: 11,
  },
  routeLabel: {
    ...typography.caption,
    color: colors.textSecondary,
    textTransform: 'uppercase',
    fontSize: 11,
  },
  destination: {
    ...typography.title,
    color: colors.textPrimary,
    marginTop: 2,
  },
  origin: {
    ...typography.captionRegular,
    color: colors.textSecondary,
    marginTop: 2,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.border,
    marginVertical: spacing.md,
  },
  metricRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: spacing.xs,
  },
  inlineIcon: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  metricLabel: {
    ...typography.caption,
    color: colors.textSecondary,
  },
  metricValue: {
    ...typography.bodyMedium,
    ...typography.tabular,
    color: colors.textPrimary,
    fontSize: 14,
  },
  shareText: {
    color: colors.success,
    fontWeight: '700',
  },
  actions: {
    gap: spacing.sm,
  },
});
