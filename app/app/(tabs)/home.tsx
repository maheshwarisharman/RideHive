import React, { useState, useEffect, useCallback, useRef } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, RefreshControl } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  Search,
  Plus,
  MapPin,
  ArrowRight,
  Clock,
  Star,
  GraduationCap,
  CarFront,
} from 'lucide-react-native';
import Animated, { FadeInDown } from 'react-native-reanimated';
import { useFocusEffect, useRouter } from 'expo-router';
import {
  Card,
  Button,
  StatusBadge,
  SeatIndicator,
  ListRow,
  Avatar,
  Skeleton,
} from '../../src/components/ui';
import { searchService } from '../../src/features/search/searchService';
import { useAuthStore } from '../../src/features/auth/authStore';
import { aiService, NudgeRecord, SuggestedPoolCardItem } from '../../src/features/ai/aiService';
import { SuggestedPoolsSection } from '../../src/features/ai/SuggestedPoolsSection';
import { NudgeBottomSheet } from '../../src/features/ai/NudgeBottomSheet';
import { renderNudgeCopy } from '../../src/features/ai/nudgeTemplates';
import { formatPaise, formatRideTime } from '../../src/lib/formatters';
import { colors, radii, spacing, typography } from '../../src/theme/tokens';

export default function HomeScreen() {
  const router = useRouter();
  const user = useAuthStore((state) => state.user);
  const profile = useAuthStore((state) => state.profile);

  const [nextRide, setNextRide] = useState<any | null>(null);
  const [leavingSoon, setLeavingSoon] = useState<any[]>([]);
  const [suggestedPools, setSuggestedPools] = useState<SuggestedPoolCardItem[]>([]);
  const [suggestedLoading, setSuggestedLoading] = useState<boolean>(true);
  const [suggestedError, setSuggestedError] = useState<string | null>(null);
  const [refreshingDemo, setRefreshingDemo] = useState<boolean>(false);
  const [demoRefreshMessage, setDemoRefreshMessage] = useState<string | null>(null);
  const [activeNudge, setActiveNudge] = useState<NudgeRecord | null>(null);
  const [nudgeSheetVisible, setNudgeSheetVisible] = useState<boolean>(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const loadData = useCallback(
    async (options?: { silent?: boolean; refreshDemo?: boolean }) => {
      if (!options?.silent) {
        setSuggestedLoading(true);
      }
      setSuggestedError(null);
      if (options?.refreshDemo && user?.id) {
        const refreshed = await aiService.requestDemoRefresh();
        if (!refreshed.error && refreshed.message) {
          setDemoRefreshMessage(refreshed.message);
        }
      }
      if (user?.id) {
        const [ride, nudges] = await Promise.all([
          searchService.fetchNextRide(user.id),
          aiService.fetchActiveNudges(user.id),
        ]);
        setNextRide(ride);
        setActiveNudge(nudges[0] || null);
      }
      const [soonPools, suggestedRes] = await Promise.all([
        searchService.fetchLeavingSoonPools(4, user?.id),
        aiService.fetchSuggestedForYouPools(user?.id, false, 3),
      ]);
      setLeavingSoon(soonPools);
      setSuggestedPools(suggestedRes.pools);
      setSuggestedError(suggestedRes.error);
      setSuggestedLoading(false);
      setLoading(false);
    },
    [user?.id]
  );

  const hasLoadedRef = useRef(false);
  useFocusEffect(
    useCallback(() => {
      const silent = hasLoadedRef.current;
      hasLoadedRef.current = true;
      void loadData(silent ? { silent: true } : { refreshDemo: true });
    }, [loadData])
  );

  useEffect(() => {
    if (!user?.id) return;
    const unsubscribe = aiService.subscribeToNudges(user.id, (nudge) => {
      setActiveNudge(nudge);
    });
    return () => {
      unsubscribe();
    };
  }, [user?.id]);

  const onRefresh = async () => {
    setRefreshing(true);
    await loadData();
    setRefreshing(false);
  };

  const onRefreshDemo = useCallback(async () => {
    setRefreshingDemo(true);
    setDemoRefreshMessage('Finding the best nearby route for you…');
    const refreshed = await aiService.requestDemoRefresh();
    if (refreshed.error) {
      setDemoRefreshMessage(refreshed.error);
      setRefreshingDemo(false);
      return;
    }
    await loadData();
    setDemoRefreshMessage(refreshed.message || 'Your suggestions and nudges are refreshed.');
    setRefreshingDemo(false);
  }, [loadData]);

  const greetingName = profile?.fullName ? profile.fullName.split(' ')[0] : 'there';

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      >
        {/* Header Greeting */}
        <Animated.View entering={FadeInDown.duration(420)} style={styles.header}>
          <View style={styles.campusTag}>
            <GraduationCap size={14} color={colors.info} />
            <Text style={styles.campusTagText}>BML MUNJAL UNIVERSITY</Text>
          </View>
          <Text style={styles.greeting}>
            Hey, {greetingName}
            <Text style={styles.greetingDot}>.</Text>
          </Text>
          <Text style={styles.subGreeting}>Good rides start with good company.</Text>
        </Animated.View>

        {/* Large "Where to?" Search Bar */}
        <Animated.View entering={FadeInDown.delay(70).duration(440)}>
          <TouchableOpacity
            activeOpacity={0.8}
            onPress={() => router.push('/modals/search')}
            style={styles.searchBar}
            accessibilityRole="button"
            accessibilityLabel="Where to? Search rides"
          >
            <Search size={20} color={colors.textPrimary} style={styles.searchIcon} />
            <Text style={styles.searchText}>Where to?</Text>
          </TouchableOpacity>
        </Animated.View>

        {/* 1. YOUR NEXT RIDE (if any) */}
        {nextRide && (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Your next ride</Text>
            <Card
              variant="elevated"
              style={styles.nextRideCard}
              onPress={() => router.push({ pathname: '/pool/[id]', params: { id: nextRide.id } })}
            >
              <View style={styles.nextRideHeader}>
                <StatusBadge status={nextRide.status} />
                <Text style={styles.nextRideRole}>
                  {nextRide.myRole === 'host' ? 'Hosting' : 'Rider'}
                </Text>
              </View>

              <Text style={styles.nextRideDest} numberOfLines={1}>
                {nextRide.destination_name}
              </Text>
              <Text style={styles.nextRideTime}>Leaves {formatRideTime(nextRide.departs_at)}</Text>

              <View style={styles.nextRideFooter}>
                <SeatIndicator
                  totalSeats={nextRide.total_seats}
                  seatsTaken={nextRide.seats_taken}
                />
                <Text style={styles.viewRideLink}>View ride details →</Text>
              </View>
            </Card>
          </View>
        )}

        {/* Create a pool & Request a ride CTA */}
        <Animated.View entering={FadeInDown.delay(130).duration(460)}>
          <Card style={styles.createCard} variant="flat">
            <View style={styles.createRow}>
              <View style={styles.createIcon}>
                <CarFront size={22} color={colors.lime} strokeWidth={2.2} />
              </View>
              <View style={styles.createTextContainer}>
                <Text style={styles.createEyebrow}>MAKE THE MOST OF THE RIDE</Text>
                <Text style={styles.createTitle}>Going somewhere?</Text>
                <Text style={styles.createSubtitle}>Find your people. Split the fare.</Text>
              </View>
              <Button
                title="Create"
                size="sm"
                icon={<Plus size={16} color={colors.primaryActionText} />}
                onPress={() => router.push('/modals/create-pool')}
              />
            </View>
            <Button
              title="Request flexible match"
              variant="secondary"
              size="sm"
              onPress={() => router.push('/modals/create-request')}
              style={{ marginTop: spacing.md }}
            />
          </Card>
        </Animated.View>

        {/* Active in-app Nudge Banner */}
        {activeNudge && (
          <Card
            variant="outlined"
            style={{ marginBottom: spacing.lg, padding: spacing.md }}
            onPress={() => setNudgeSheetVisible(true)}
          >
            <Text style={{ ...typography.caption, color: colors.success, fontWeight: '700' }}>
              {renderNudgeCopy(activeNudge.payload).savingBadge}
            </Text>
            <Text style={{ ...typography.bodyMedium, color: colors.textPrimary, marginTop: 2 }}>
              {renderNudgeCopy(activeNudge.payload).headline}
            </Text>
            <Text
              style={{ ...typography.captionRegular, color: colors.textSecondary, marginTop: 2 }}
            >
              {renderNudgeCopy(activeNudge.payload).body}
            </Text>
          </Card>
        )}

        {/* Suggested for you */}
        <SuggestedPoolsSection
          pools={suggestedPools}
          loading={suggestedLoading}
          error={suggestedError}
          onRetry={loadData}
          onSelectPool={(poolId) => router.push({ pathname: '/pool/[id]', params: { id: poolId } })}
          refreshingDemo={refreshingDemo}
          demoRefreshMessage={demoRefreshMessage}
          onRefreshDemo={onRefreshDemo}
        />

        {/* 2. LEAVING SOON */}
        <View style={styles.section}>
          <View style={styles.sectionHeadingRow}>
            <Text style={styles.sectionTitle}>Leaving soon</Text>
            <View style={styles.liveTag}>
              <View style={styles.liveDot} />
              <Text style={styles.liveText}>NEXT UP</Text>
            </View>
          </View>
          {loading ? (
            <Card variant="flat" style={styles.leavingSoonSkeleton}>
              <Skeleton width="60%" height={16} style={{ marginBottom: 8 }} />
              <Skeleton width="40%" height={12} />
            </Card>
          ) : leavingSoon.length > 0 ? (
            <View>
              {leavingSoon.map((p) => (
                <Card
                  key={p.id}
                  variant="outlined"
                  style={styles.soonCard}
                  onPress={() => router.push({ pathname: '/pool/[id]', params: { id: p.id } })}
                >
                  <View style={styles.soonHeader}>
                    <Text style={styles.soonDest} numberOfLines={1}>
                      {p.destination_name}
                    </Text>
                    <StatusBadge
                      status={p.join_mode === 'instant' ? 'open' : 'pending'}
                      label={p.join_mode === 'instant' ? 'Instant' : 'Approval'}
                    />
                  </View>
                  <Text style={styles.soonTime}>Leaves {formatRideTime(p.departs_at)}</Text>
                  <View style={styles.soonFooter}>
                    <SeatIndicator totalSeats={p.total_seats} seatsTaken={p.seats_taken} />
                    <Text style={styles.soonFare}>
                      ~{formatPaise(Math.round(p.estimated_fare_min / p.total_seats))} / person
                    </Text>
                  </View>
                </Card>
              ))}
            </View>
          ) : (
            <Card variant="flat" style={styles.noPoolsCard}>
              <Text style={styles.noPoolsText}>No pools departing in the next few hours.</Text>
            </Card>
          )}
        </View>

        {/* 3. POPULAR DESTINATIONS */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Popular destinations</Text>
          <Card style={styles.listCard} variant="outlined">
            <ListRow
              title="IGI Airport Terminal 3"
              subtitle="International & Domestic Hub"
              leading={<MapPin size={20} color={colors.textSecondary} />}
              showChevron
              onPress={() =>
                router.push({
                  pathname: '/modals/search',
                  params: {
                    destName: 'IGI Airport Terminal 3 (T3)',
                    destLat: '28.55616',
                    destLng: '77.08638',
                  },
                })
              }
            />
            <ListRow
              title="Millennium City Centre Metro"
              subtitle="Yellow Line · Gurugram (HUDA)"
              leading={<MapPin size={20} color={colors.textSecondary} />}
              showChevron
              onPress={() =>
                router.push({
                  pathname: '/modals/search',
                  params: {
                    destName: 'Millennium City Centre Gurugram Metro',
                    destLat: '28.45927',
                    destLng: '77.07268',
                  },
                })
              }
            />
            <ListRow
              title="New Delhi Railway Station (NDLS)"
              subtitle="Paharganj / Ajmeri Gate"
              leading={<MapPin size={20} color={colors.textSecondary} />}
              showChevron
              onPress={() =>
                router.push({
                  pathname: '/modals/search',
                  params: {
                    destName: 'New Delhi Railway Station (NDLS)',
                    destLat: '28.64290',
                    destLng: '77.21950',
                  },
                })
              }
            />
            <ListRow
              title="DLF Cyber Hub"
              subtitle="Cyber City, Gurugram"
              leading={<MapPin size={20} color={colors.textSecondary} />}
              showChevron
              onPress={() =>
                router.push({
                  pathname: '/modals/search',
                  params: {
                    destName: 'DLF Cyber Hub / Cyber City',
                    destLat: '28.49500',
                    destLng: '77.08900',
                  },
                })
              }
            />
          </Card>
        </View>
      </ScrollView>
      <NudgeBottomSheet
        visible={nudgeSheetVisible}
        nudge={activeNudge}
        onClose={() => setNudgeSheetVisible(false)}
        onAccept={async (n) => {
          const res = await aiService.acceptNudge(n.id);
          if (res.status === 'accepted') {
            setActiveNudge(null);
            await loadData();
            if (res.poolId) {
              router.push({ pathname: '/pool/[id]', params: { id: res.poolId } });
            }
          }
          return res;
        }}
        onDismiss={async (n, suppressRoute) => {
          await aiService.dismissNudge(n.id, suppressRoute);
          setActiveNudge(null);
        }}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.background,
  },
  content: {
    padding: spacing.lg,
    paddingBottom: spacing['4xl'],
  },
  header: {
    marginBottom: spacing.xl,
  },
  campusTag: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    backgroundColor: colors.mint,
    borderRadius: radii.full,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs + 2,
    marginBottom: spacing.md,
  },
  campusTagText: {
    ...typography.caption,
    color: colors.info,
    fontSize: 10,
    letterSpacing: 1.1,
    marginLeft: spacing.xs,
  },
  greetingDot: {
    color: colors.info,
  },
  greeting: {
    ...typography.title,
    color: colors.pine,
  },
  subGreeting: {
    ...typography.body,
    color: colors.textSecondary,
    marginTop: spacing.xs,
  },
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    marginBottom: spacing.lg,
    minHeight: 52,
  },
  searchIcon: {
    marginRight: spacing.md,
  },
  searchText: {
    ...typography.heading,
    color: colors.textPrimary,
  },
  createCard: {
    marginBottom: spacing.xl,
    backgroundColor: colors.pine,
    borderColor: colors.pine,
    borderRadius: radii.lg,
    padding: spacing.lg,
  },
  createRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  createTextContainer: {
    flex: 1,
    marginRight: spacing.md,
  },
  createIcon: {
    width: 44,
    height: 44,
    borderRadius: 15,
    backgroundColor: '#2C514C',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: spacing.md,
  },
  createEyebrow: {
    ...typography.caption,
    color: colors.lime,
    fontSize: 9,
    letterSpacing: 1,
    marginBottom: 3,
  },
  createTitle: {
    ...typography.bodyMedium,
    fontWeight: '600',
    color: colors.white,
  },
  createSubtitle: {
    ...typography.captionRegular,
    color: '#D3DFD9',
    marginTop: 2,
  },
  section: {
    marginBottom: spacing.xl,
  },
  sectionTitle: {
    ...typography.heading,
    color: colors.textPrimary,
    marginBottom: spacing.md,
  },
  sectionHeadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.md,
  },
  liveTag: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.mint,
    borderRadius: radii.full,
    paddingHorizontal: spacing.sm,
    paddingVertical: 4,
  },
  liveDot: {
    width: 6,
    height: 6,
    borderRadius: radii.full,
    backgroundColor: colors.success,
    marginRight: 5,
  },
  liveText: {
    ...typography.caption,
    color: colors.success,
    fontSize: 9,
    letterSpacing: 0.8,
  },
  nextRideCard: {
    padding: spacing.md,
  },
  nextRideHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: spacing.xs,
  },
  nextRideRole: {
    ...typography.caption,
    color: colors.textSecondary,
    fontWeight: '600',
    textTransform: 'uppercase',
  },
  nextRideDest: {
    ...typography.title,
    color: colors.textPrimary,
  },
  nextRideTime: {
    ...typography.body,
    color: colors.textSecondary,
    marginTop: 2,
  },
  nextRideFooter: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: spacing.md,
    paddingTop: spacing.xs,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  viewRideLink: {
    ...typography.caption,
    color: colors.info,
    fontWeight: '600',
  },
  soonCard: {
    padding: spacing.md,
    marginBottom: spacing.sm,
  },
  soonHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  soonDest: {
    ...typography.heading,
    color: colors.textPrimary,
    flex: 1,
    marginRight: spacing.sm,
  },
  soonTime: {
    ...typography.captionRegular,
    color: colors.textSecondary,
    marginTop: 2,
  },
  soonFooter: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: spacing.sm,
    paddingTop: spacing.xs,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  soonFare: {
    ...typography.bodyMedium,
    ...typography.tabular,
    color: colors.success,
    fontWeight: '600',
  },
  leavingSoonSkeleton: {
    padding: spacing.md,
  },
  noPoolsCard: {
    padding: spacing.md,
    alignItems: 'center',
  },
  noPoolsText: {
    ...typography.captionRegular,
    color: colors.textSecondary,
  },
  listCard: {
    padding: 0,
    overflow: 'hidden',
  },
});
