import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { Calendar, Clock, Shield } from 'lucide-react-native';
import {
  Button,
  Card,
  DateTimePickerModal,
  ScreenHeader,
  Stepper,
  Toast,
} from '../../src/components/ui';
import { LocationPicker } from '../../src/features/maps/LocationPicker';
import { LocationItem } from '../../src/features/maps/mapsService';
import { useAuthStore } from '../../src/features/auth/authStore';
import { aiService, RequestStatus } from '../../src/features/ai/aiService';
import { FlexibilityControl, FlexibilityOption } from '../../src/features/ai/FlexibilityControl';
import { aiStrings } from '../../src/features/ai/strings';
import { config } from '../../src/lib/config';
import { formatRideTime } from '../../src/lib/formatters';
import { supabase } from '../../src/lib/supabase';
import { colors, radii, spacing, typography } from '../../src/theme/tokens';

export default function CreateRideRequestModal() {
  const router = useRouter();
  const user = useAuthStore((state) => state.user);

  const [origin] = useState<LocationItem>({
    name: config.campus.name,
    latitude: config.campus.latitude,
    longitude: config.campus.longitude,
  });
  const [destination, setDestination] = useState<LocationItem | null>(null);
  const [preferredDeparture, setPreferredDeparture] = useState<Date>(
    new Date(Date.now() + 45 * 60 * 1000)
  );
  const [flexibility, setFlexibility] = useState<FlexibilityOption>(15);
  const [seats, setSeats] = useState<number>(1);
  const [womenOnlyEligible, setWomenOnlyEligible] = useState<boolean>(false);
  const [womenOnlyRequired, setWomenOnlyRequired] = useState<boolean>(false);
  const [timePickerVisible, setTimePickerVisible] = useState<boolean>(false);

  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [activeRequestId, setActiveRequestId] = useState<string | null>(null);
  const [requestStatus, setRequestStatus] = useState<RequestStatus>('open');

  useEffect(() => {
    if (!user?.id) return;
    let mounted = true;
    supabase
      .from('profiles')
      .select('women_only_eligible')
      .eq('id', user.id)
      .single()
      .then(({ data }) => {
        if (mounted && data) {
          const row = data as unknown as { women_only_eligible?: boolean };
          setWomenOnlyEligible(Boolean(row.women_only_eligible));
        }
      });
    return () => {
      mounted = false;
    };
  }, [user?.id]);

  // Realtime subscription while looking for a pool
  useEffect(() => {
    if (!activeRequestId) return;
    const unsubscribe = aiService.subscribeToRideRequest(activeRequestId, (nextStatus, poolId) => {
      setRequestStatus(nextStatus);
      if (nextStatus === 'proposed' && poolId) {
        router.replace({ pathname: '/proposal/[id]', params: { id: poolId } });
      } else if (nextStatus === 'matched' && poolId) {
        router.replace({ pathname: '/pool/[id]', params: { id: poolId } });
      }
    });
    return () => {
      unsubscribe();
    };
  }, [activeRequestId, router]);

  const handleSubmit = async () => {
    if (!user) {
      router.push('/(auth)/sign-in');
      return;
    }
    if (!destination) {
      setErrorMsg('Please select a destination.');
      return;
    }
    setSubmitting(true);
    setErrorMsg(null);
    const res = await aiService.createRideRequest({
      originName: origin.name,
      originLat: origin.latitude,
      originLng: origin.longitude,
      destinationName: destination.name,
      destLat: destination.latitude,
      destLng: destination.longitude,
      preferredDeparture,
      flexibilityMinutes: flexibility,
      seats,
      womenOnlyRequired: womenOnlyEligible ? womenOnlyRequired : false,
    });
    setSubmitting(false);

    if (res.error || !res.requestId) {
      setErrorMsg(res.error || 'Could not create ride request.');
      return;
    }
    setActiveRequestId(res.requestId);
    setRequestStatus('open');
  };

  const handleCancelRequest = async () => {
    if (!activeRequestId) return;
    setSubmitting(true);
    await aiService.cancelRideRequest(activeRequestId);
    setSubmitting(false);
    router.back();
  };

  if (activeRequestId) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <ScreenHeader title={aiStrings.requestCreateTitle} showBack />
        <View style={styles.lookingContainer}>
          <ActivityIndicator
            size="large"
            color={colors.pine}
            style={{ marginBottom: spacing.lg }}
          />
          <Text style={styles.lookingTitle}>{aiStrings.requestLookingTitle}</Text>
          <Text style={styles.lookingSubtitle}>{aiStrings.requestLookingSubtitle}</Text>
          <Card variant="outlined" style={styles.lookingMetaCard}>
            <Text style={styles.metaLabel}>Destination</Text>
            <Text style={styles.metaValue}>{destination?.name}</Text>
            <Text style={[styles.metaLabel, { marginTop: spacing.sm }]}>Window</Text>
            <Text style={styles.metaValue}>
              {formatRideTime(preferredDeparture)} (±{flexibility} min)
            </Text>
            <Text style={[styles.metaLabel, { marginTop: spacing.sm }]}>Status</Text>
            <Text style={styles.metaValue}>{requestStatus.toUpperCase()}</Text>
          </Card>
          <Button
            title={aiStrings.requestCancelButton}
            variant="secondary"
            onPress={handleCancelRequest}
            loading={submitting}
            style={{ width: '100%', marginTop: spacing.xl }}
          />
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safeArea}>
      <ScreenHeader title={aiStrings.requestCreateTitle} showBack />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {errorMsg && <Toast message={errorMsg} type="error" style={{ marginBottom: spacing.md }} />}

        <Text style={styles.sectionLabel}>Destination</Text>
        <LocationPicker
          selectedLocation={destination}
          onSelect={setDestination}
          onClear={() => setDestination(null)}
        />

        <Text style={[styles.sectionLabel, { marginTop: spacing.lg }]}>Preferred departure</Text>
        <TouchableOpacity
          activeOpacity={0.8}
          onPress={() => setTimePickerVisible(true)}
          style={styles.timePickerBtn}
          accessibilityRole="button"
          accessibilityLabel="Select preferred departure time"
        >
          <Calendar size={18} color={colors.textPrimary} style={{ marginRight: spacing.sm }} />
          <Text style={styles.timePickerText}>{formatRideTime(preferredDeparture)}</Text>
          <Clock size={16} color={colors.textSecondary} />
        </TouchableOpacity>

        <FlexibilityControl
          value={flexibility}
          preferredDeparture={preferredDeparture}
          onChange={setFlexibility}
        />

        <Card variant="flat" style={styles.seatsCard}>
          <Stepper label="Seats needed" value={seats} min={1} max={4} onChange={setSeats} />
        </Card>

        {womenOnlyEligible && (
          <Card variant="outlined" style={styles.womenOnlyCard}>
            <View style={styles.womenOnlyRow}>
              <View style={{ flex: 1, marginRight: spacing.md }}>
                <View style={styles.womenOnlyTitleRow}>
                  <Shield size={16} color={colors.info} style={{ marginRight: spacing.xs }} />
                  <Text style={styles.womenOnlyTitle}>{aiStrings.womenOnlyToggleLabel}</Text>
                </View>
                <Text style={styles.womenOnlyHint}>{aiStrings.womenOnlyToggleHint}</Text>
              </View>
              <Switch
                value={womenOnlyRequired}
                onValueChange={setWomenOnlyRequired}
                trackColor={{ false: colors.border, true: colors.info }}
                thumbColor={colors.white}
                accessibilityLabel={aiStrings.womenOnlyToggleLabel}
              />
            </View>
          </Card>
        )}

        <Button
          title="Find compatible pool"
          onPress={handleSubmit}
          loading={submitting}
          disabled={!destination}
          style={{ marginTop: spacing.xl }}
        />

        <DateTimePickerModal
          visible={timePickerVisible}
          value={preferredDeparture}
          minimumDate={new Date()}
          onChange={setPreferredDeparture}
          onClose={() => setTimePickerVisible(false)}
        />
      </ScrollView>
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
  sectionLabel: {
    ...typography.caption,
    color: colors.textSecondary,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginBottom: spacing.sm,
  },
  timePickerBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 48,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.sm,
    paddingHorizontal: spacing.md,
  },
  timePickerText: {
    ...typography.bodyMedium,
    color: colors.textPrimary,
    flex: 1,
  },
  seatsCard: {
    marginTop: spacing.lg,
    padding: spacing.md,
  },
  womenOnlyCard: {
    marginTop: spacing.md,
    padding: spacing.md,
  },
  womenOnlyRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  womenOnlyTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  womenOnlyTitle: {
    ...typography.bodyMedium,
    color: colors.textPrimary,
  },
  womenOnlyHint: {
    ...typography.captionRegular,
    color: colors.textSecondary,
    marginTop: 2,
  },
  lookingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: spacing.xl,
  },
  lookingTitle: {
    ...typography.title,
    color: colors.textPrimary,
    textAlign: 'center',
    marginBottom: spacing.sm,
  },
  lookingSubtitle: {
    ...typography.body,
    color: colors.textSecondary,
    textAlign: 'center',
    marginBottom: spacing.xl,
  },
  lookingMetaCard: {
    width: '100%',
    padding: spacing.md,
  },
  metaLabel: {
    ...typography.caption,
    color: colors.textSecondary,
    textTransform: 'uppercase',
    fontSize: 11,
  },
  metaValue: {
    ...typography.bodyMedium,
    color: colors.textPrimary,
    marginTop: 2,
  },
});
