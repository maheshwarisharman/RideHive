import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AlertTriangle } from 'lucide-react-native';
import { Card, ErrorState, ScreenHeader } from '../src/components/ui';
import { AiInsightsData, aiService } from '../src/features/ai/aiService';
import { aiStrings } from '../src/features/ai/strings';
import { config } from '../src/lib/config';
import { formatRideTime } from '../src/lib/formatters';
import { colors, radii, spacing, typography } from '../src/theme/tokens';

export default function AiInsightsScreen() {
  const [data, setData] = useState<AiInsightsData | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await aiService.fetchAiInsights();
    if (!res) {
      setError('Could not fetch AI insights.');
    } else {
      setData(res);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    if (config.features.aiInsightsEnabled) {
      load();
    } else {
      setLoading(false);
    }
  }, [load]);

  if (!config.features.aiInsightsEnabled) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <ScreenHeader title={aiStrings.aiInsightsTitle} showBack />
        <View style={styles.center}>
          <Text style={styles.disabledText}>
            AI insights is gated behind the developer feature flag.
          </Text>
        </View>
      </SafeAreaView>
    );
  }

  const dataSource =
    data?.activeModel?.data_composition?.data_source ||
    data?.forecastsNext48h[0]?.data_source ||
    'synthetic';
  const isSynthetic = dataSource === 'synthetic' || dataSource === 'baseline_fallback';

  return (
    <SafeAreaView style={styles.safeArea}>
      <ScreenHeader title={aiStrings.aiInsightsTitle} showBack />
      <ScrollView contentContainerStyle={styles.content}>
        {isSynthetic && (
          <Card variant="flat" style={styles.syntheticBanner}>
            <View style={styles.bannerRow}>
              <AlertTriangle size={18} color={colors.textPrimary} style={{ marginRight: spacing.sm }} />
              <Text style={styles.bannerText}>{aiStrings.syntheticBanner}</Text>
            </View>
          </Card>
        )}

        {loading ? (
          <ActivityIndicator size="large" color={colors.pine} />
        ) : error ? (
          <ErrorState title="Failed to load insights" message={error} onRetry={load} />
        ) : (
          <>
            <Card variant="outlined" style={styles.sectionCard}>
              <Text style={styles.sectionTitle}>Active Model</Text>
              <Text style={styles.metaText}>
                Algorithm: {data?.activeModel?.algorithm || 'baseline_fallback'}
              </Text>
              <Text style={styles.metaText}>Data source: {dataSource}</Text>
              <Text style={styles.metaText}>
                Version ID: {data?.activeModel?.id || 'None (fallback active)'}
              </Text>
            </Card>

            <Card variant="outlined" style={styles.sectionCard}>
              <Text style={styles.sectionTitle}>Next 48h Demand Forecasts (Top Buckets)</Text>
              {data?.forecastsNext48h.length ? (
                data.forecastsNext48h.slice(0, 12).map((f, idx) => (
                  <View key={`${f.hotspot_id}-${f.bucket_start}-${idx}`} style={styles.row}>
                    <View style={{ flex: 1, marginRight: spacing.sm }}>
                      <Text style={styles.rowTitle} numberOfLines={1}>
                        {f.hotspot_name} ({f.direction})
                      </Text>
                      <Text style={styles.rowSub}>{formatRideTime(f.bucket_start)}</Text>
                    </View>
                    <Text style={styles.rowVal}>
                      {f.expected_requests.toFixed(2)} req
                    </Text>
                  </View>
                ))
              ) : (
                <Text style={styles.emptyText}>No forecasts generated yet.</Text>
              )}
            </Card>

            <Card variant="outlined" style={styles.sectionCard}>
              <Text style={styles.sectionTitle}>Last 7 Days: Forecast vs Actual</Text>
              {data?.accuracyLast7d.length ? (
                data.accuracyLast7d.slice(0, 12).map((a, idx) => (
                  <View key={`${a.hotspot_id}-${a.bucket_start}-${idx}`} style={styles.row}>
                    <View style={{ flex: 1, marginRight: spacing.sm }}>
                      <Text style={styles.rowTitle} numberOfLines={1}>
                        {a.hotspot_name} ({a.direction})
                      </Text>
                      <Text style={styles.rowSub}>{formatRideTime(a.bucket_start)}</Text>
                    </View>
                    <Text style={styles.rowVal}>
                      Pred {a.predicted.toFixed(2)} / Act {a.actual}
                    </Text>
                  </View>
                ))
              ) : (
                <Text style={styles.emptyText}>No evaluated accuracy buckets yet.</Text>
              )}
            </Card>
          </>
        )}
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
    padding: spacing.xl,
  },
  disabledText: {
    ...typography.body,
    color: colors.textSecondary,
    textAlign: 'center',
  },
  content: {
    padding: spacing.lg,
    paddingBottom: spacing['4xl'],
  },
  syntheticBanner: {
    backgroundColor: colors.peach,
    borderColor: colors.warning,
    borderRadius: radii.md,
    marginBottom: spacing.md,
  },
  bannerRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  bannerText: {
    ...typography.bodyMedium,
    color: colors.textPrimary,
    fontWeight: '700',
    flex: 1,
  },
  sectionCard: {
    padding: spacing.md,
    marginBottom: spacing.md,
  },
  sectionTitle: {
    ...typography.heading,
    color: colors.textPrimary,
    marginBottom: spacing.sm,
  },
  metaText: {
    ...typography.captionRegular,
    color: colors.textSecondary,
    marginBottom: 2,
  },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: spacing.xs,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  rowTitle: {
    ...typography.caption,
    color: colors.textPrimary,
  },
  rowSub: {
    ...typography.captionRegular,
    color: colors.textSecondary,
    fontSize: 11,
  },
  rowVal: {
    ...typography.caption,
    ...typography.tabular,
    color: colors.info,
    fontWeight: '600',
  },
  emptyText: {
    ...typography.captionRegular,
    color: colors.textSecondary,
  },
});
