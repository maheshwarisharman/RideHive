import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Linking,
  Modal,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  Phone,
  CreditCard,
  Bell,
  Bookmark,
  Shield,
  LogOut,
  Trash2,
  X,
  PhoneCall,
  UserCheck,
  Star,
  Lock,
  Eye,
  GraduationCap,
} from 'lucide-react-native';
import { useRouter } from 'expo-router';
import {
  Avatar,
  Card,
  ListRow,
  Button,
  TextField,
  Toast,
  SegmentedControl,
} from '../../src/components/ui';
import { colors, radii, spacing, typography } from '../../src/theme/tokens';
import { supabase } from '../../src/lib/supabase';
import { useAuthStore } from '../../src/features/auth/authStore';
import {
  safetyService,
  BlockedUserItem,
  NotificationPrefs,
  SuppressedRouteEntry,
} from '../../src/features/safety/safetyService';
import { aiStrings } from '../../src/features/ai/strings';
import { config } from '../../src/lib/config';
import { getDisplayName, formatCohort, PrivacyMode } from '../../src/lib/privacy';

export default function AccountScreen() {
  const router = useRouter();
  const user = useAuthStore((state: any) => state.user);

  const [profile, setProfile] = useState<any>(null);
  const [privateProfile, setPrivateProfile] = useState<any>(null);
  const [loading, setLoading] = useState(true);

  // Modals
  const [coordinationModalVisible, setCoordinationModalVisible] = useState(false);
  const [prefsModalVisible, setPrefsModalVisible] = useState(false);
  const [safetyModalVisible, setSafetyModalVisible] = useState(false);
  const [privacyModalVisible, setPrivacyModalVisible] = useState(false);

  // Form states
  const [phoneInput, setPhoneInput] = useState('');
  const [upiInput, setUpiInput] = useState('');
  const [submittingCoordination, setSubmittingCoordination] = useState(false);

  // Privacy form states
  const [branchInput, setBranchInput] = useState('CSE');
  const [batchInput, setBatchInput] = useState(2026);
  const [privacyModeInput, setPrivacyModeInput] = useState<PrivacyMode>('cohort');
  const [sharePhoneInput, setSharePhoneInput] = useState(false);
  const [womenOnlyEligibleInput, setWomenOnlyEligibleInput] = useState(false);
  const [submittingPrivacy, setSubmittingPrivacy] = useState(false);

  // Notification prefs state
  const [prefs, setPrefs] = useState<NotificationPrefs>({
    pool_updates: true,
    chat_messages: true,
    departure_reminders: true,
    ride_alerts: true,
    payment_updates: true,
    nudge_join_suggested: true,
    nudge_shift_departure: true,
    nudge_invite_open: true,
    suppressed_routes: [],
  });

  // Blocked users
  const [blockedUsers, setBlockedUsers] = useState<BlockedUserItem[]>([]);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const loadProfile = useCallback(async () => {
    if (!user?.id) return;
    setLoading(true);

    try {
      const [profileRes, privateRes, prefsRes, blockedRes] = await Promise.all([
        (supabase.from('profiles') as any).select('*').eq('id', user.id).single(),
        (supabase.from('profile_private') as any).select('*').eq('user_id', user.id).single(),
        safetyService.fetchNotificationPrefs(),
        safetyService.fetchBlockedUsers(),
      ]);

      if (profileRes.data) {
        setProfile(profileRes.data);
        setUpiInput(profileRes.data.upi_id || '');
        setBranchInput(profileRes.data.branch || 'CSE');
        setBatchInput(profileRes.data.batch || 2026);
        setPrivacyModeInput(profileRes.data.privacy_mode || 'cohort');
        setWomenOnlyEligibleInput(Boolean(profileRes.data.women_only_eligible));
      }
      if (privateRes.data) {
        setPrivateProfile(privateRes.data);
        setPhoneInput(privateRes.data.phone || '');
        setSharePhoneInput(!!privateRes.data.share_phone);
      }
      setPrefs(prefsRes);
      setBlockedUsers(blockedRes);
    } catch {
      // Non-blocking fallback
    } finally {
      setLoading(false);
    }
  }, [user?.id]);

  useEffect(() => {
    loadProfile();
  }, [loadProfile]);

  const handleSaveCoordination = async () => {
    setSubmittingCoordination(true);
    const res = await safetyService.updateCoordinationDetails({
      phone: phoneInput,
      upiId: upiInput,
      sharePhone: sharePhoneInput,
    });
    setSubmittingCoordination(false);

    if (res.success) {
      setToastMessage('Contact & UPI details updated.');
      setCoordinationModalVisible(false);
      loadProfile();
    } else {
      Alert.alert('Update Failed', res.error?.message || 'Could not save details.');
    }
  };

  const handleSavePrivacy = async () => {
    setSubmittingPrivacy(true);
    const [res, woOk] = await Promise.all([
      safetyService.updatePrivacySettings({
        branch: branchInput,
        batch: batchInput,
        privacyMode: privacyModeInput,
        sharePhone: sharePhoneInput,
      }),
      safetyService.updateWomenOnlyEligible(womenOnlyEligibleInput),
    ]);
    setSubmittingPrivacy(false);

    if (res.success && woOk) {
      setToastMessage('Privacy settings updated.');
      setPrivacyModalVisible(false);
      loadProfile();
    } else {
      Alert.alert('Update Failed', res.error?.message || 'Could not save privacy settings.');
    }
  };

  const handleTogglePref = async (
    key: Exclude<keyof NotificationPrefs, 'suppressed_routes'>
  ) => {
    const nextVal = !prefs[key];
    const newPrefs = { ...prefs, [key]: nextVal };
    setPrefs(newPrefs);
    await safetyService.updateNotificationPrefs({ [key]: nextVal });
  };

  const handleRestoreRoute = async (entry: SuppressedRouteEntry) => {
    const res = await safetyService.restoreSuppressedRoute(entry, prefs.suppressed_routes);
    if (res.success) {
      setPrefs((prev) => ({ ...prev, suppressed_routes: res.nextRoutes }));
      setToastMessage('Route suggestions restored.');
    }
  };

  const handleUnblock = async (blockedUserId: string) => {
    const res = await safetyService.unblockUser(blockedUserId);
    if (res.success) {
      setBlockedUsers((prev) => prev.filter((b) => b.blockedUserId !== blockedUserId));
      setToastMessage('User unblocked.');
    }
  };

  const handleEmergencyCall = () => {
    Linking.openURL('tel:+911242671000');
  };

  const handleSignOut = async () => {
    Alert.alert('Sign out', 'Are you sure you want to sign out?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Sign out',
        style: 'destructive',
        onPress: async () => {
          await supabase.auth.signOut();
          router.replace('/(auth)/sign-in');
        },
      },
    ]);
  };

  const handleDeleteAccount = () => {
    Alert.alert(
      'Delete Account',
      'This will permanently delete your profile, ride history, and tokens. This action cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete Permanently',
          style: 'destructive',
          onPress: async () => {
            const res = await safetyService.deleteAccount();
            if (res.success) {
              router.replace('/(auth)/sign-in');
            } else {
              Alert.alert('Error', 'Could not delete account.');
            }
          },
        },
      ]
    );
  };

  const cohortLabel = formatCohort(profile?.branch, profile?.batch);
  const publicDisplayName = getDisplayName({
    fullName: profile?.full_name,
    branch: profile?.branch,
    batch: profile?.batch,
    privacyMode: profile?.privacy_mode,
  });
  const legalName = profile?.full_name || user?.email?.split('@')[0] || 'BMU Student';
  const displayEmail = user?.email || 'student@bmu.edu.in';
  const ratingAvg = (profile?.rating_avg || 5.0).toFixed(1);
  const rideCount = profile?.ride_count || 0;

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      {toastMessage && <Toast message={toastMessage} type="success" />}

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <View style={styles.header}>
          <Text style={styles.title}>Account</Text>
        </View>

        {/* Profile Card */}
        <Card style={styles.profileCard} variant="outlined">
          <View style={styles.profileRow}>
            <Avatar
              name={publicDisplayName}
              avatarUrl={profile?.privacy_mode === 'cohort' ? null : profile?.avatar_url}
              size="lg"
            />
            <View style={styles.profileDetails}>
              <Text style={styles.profileName}>{legalName}</Text>
              <Text style={styles.profileEmail}>{displayEmail}</Text>
              <View style={styles.statsRow}>
                <Star
                  size={13}
                  color={colors.warning}
                  fill={colors.warning}
                  style={{ marginRight: 4 }}
                />
                <Text style={styles.statsText}>
                  {ratingAvg} · {rideCount} rides completed
                </Text>
              </View>
              <View style={styles.privacyBadgeRow}>
                <Shield size={12} color={colors.textSecondary} style={{ marginRight: 4 }} />
                <Text style={styles.privacyBadgeText}>
                  Visible as:{' '}
                  <Text style={{ fontWeight: '700', color: colors.textPrimary }}>
                    {publicDisplayName}
                  </Text>
                </Text>
              </View>
            </View>
          </View>
        </Card>

        {/* Privacy & Identity Section */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Privacy & Identity</Text>
          <Card style={styles.cardGroup} variant="outlined">
            <ListRow
              title="Identity Display Mode"
              subtitle={
                profile?.privacy_mode === 'cohort'
                  ? `Cohort Only (${cohortLabel})`
                  : profile?.privacy_mode === 'masked'
                    ? `Masked (${publicDisplayName})`
                    : `Full Legal Name (${legalName})`
              }
              leading={<Shield size={20} color={colors.textSecondary} />}
              showChevron
              onPress={() => setPrivacyModalVisible(true)}
            />
            <ListRow
              title="Phone Privacy Shield"
              subtitle={
                privateProfile?.share_phone
                  ? 'Shared with confirmed co-riders'
                  : 'Shielded · Coordination in chat only'
              }
              leading={<Lock size={20} color={colors.textSecondary} />}
              showChevron
              onPress={() => setPrivacyModalVisible(true)}
            />
          </Card>
        </View>

        {/* Ride Coordination Details */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Ride Coordination</Text>
          <Card style={styles.cardGroup} variant="outlined">
            <ListRow
              title="Phone number"
              subtitle={
                privateProfile?.phone
                  ? `${privateProfile.phone} (${privateProfile?.share_phone ? 'Shared' : 'Hidden'})`
                  : 'Add phone for co-riders'
              }
              leading={<Phone size={20} color={colors.textSecondary} />}
              showChevron
              onPress={() => setCoordinationModalVisible(true)}
            />
            <ListRow
              title="UPI ID"
              subtitle={profile?.upi_id ? profile.upi_id : 'Add UPI ID to receive fare splits'}
              leading={<CreditCard size={20} color={colors.textSecondary} />}
              showChevron
              onPress={() => setCoordinationModalVisible(true)}
            />
            <ListRow
              title="Saved ride alerts"
              subtitle="Manage departure alerts for NCR routes"
              leading={<Bookmark size={20} color={colors.textSecondary} />}
              showChevron
              onPress={() => router.push('/(tabs)/inbox')}
            />
          </Card>
        </View>

        {/* Preferences & Safety */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Preferences & Safety</Text>
          <Card style={styles.cardGroup} variant="outlined">
            <ListRow
              title="Notifications"
              subtitle="Push alerts, ride reminders, and chat"
              leading={<Bell size={20} color={colors.textSecondary} />}
              showChevron
              onPress={() => setPrefsModalVisible(true)}
            />
            <ListRow
              title="Campus Safety & Blocked Users"
              subtitle="Security hotline, safety escort & blocked riders"
              leading={<Shield size={20} color={colors.textSecondary} />}
              showChevron
              onPress={() => setSafetyModalVisible(true)}
            />
            {config.features.aiInsightsEnabled && (
              <ListRow
                title={aiStrings.aiInsightsTitle}
                subtitle="Forecasts vs actuals and active model metadata"
                leading={<Eye size={20} color={colors.textSecondary} />}
                showChevron
                onPress={() => router.push('/ai-insights')}
              />
            )}
          </Card>
        </View>

        {/* Sign Out & Account Action */}
        <View style={styles.actionsGroup}>
          <TouchableOpacity
            style={styles.actionRow}
            onPress={handleSignOut}
            accessibilityRole="button"
          >
            <LogOut size={20} color={colors.textPrimary} style={styles.actionIcon} />
            <Text style={styles.actionText}>Sign out</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.actionRow}
            onPress={handleDeleteAccount}
            accessibilityRole="button"
          >
            <Trash2 size={20} color={colors.error} style={styles.actionIcon} />
            <Text style={[styles.actionText, styles.dangerText]}>Delete account</Text>
          </TouchableOpacity>
        </View>
      </ScrollView>

      {/* Modal 1: Edit Coordination Details */}
      <Modal
        visible={coordinationModalVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setCoordinationModalVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.sheetContainer}>
            <View style={styles.sheetHeader}>
              <Text style={styles.sheetTitle}>Coordination Details</Text>
              <TouchableOpacity onPress={() => setCoordinationModalVisible(false)}>
                <X size={20} color={colors.textSecondary} />
              </TouchableOpacity>
            </View>

            <Text style={styles.sheetSubtitle}>
              Phone numbers are strictly private and revealed only to confirmed co-riders in your
              pool. UPI ID is used by co-riders to transfer fare splits directly to you.
            </Text>

            <TextField
              label="Mobile Number"
              placeholder="+91 98765 43210"
              keyboardType="phone-pad"
              value={phoneInput}
              onChangeText={setPhoneInput}
            />

            <TextField
              label="UPI ID"
              placeholder="e.g. name@okhdfcbank"
              autoCapitalize="none"
              value={upiInput}
              onChangeText={setUpiInput}
            />

            {phoneInput.length > 0 && (
              <Card variant="outlined" style={styles.phonePrivacyCard}>
                <View style={styles.toggleRow}>
                  <View style={styles.toggleTextGroup}>
                    <Text style={styles.toggleTitle}>Share Phone with Co-Riders</Text>
                    <Text style={styles.toggleSubtitle}>
                      {sharePhoneInput
                        ? 'Revealed only to confirmed pool riders.'
                        : 'Hidden. Coordinate exclusively via in-app chat.'}
                    </Text>
                  </View>
                  <Switch
                    value={sharePhoneInput}
                    onValueChange={setSharePhoneInput}
                    trackColor={{ false: colors.border, true: colors.info }}
                    thumbColor="#FFFFFF"
                  />
                </View>
              </Card>
            )}

            <Button
              title="Save Details"
              onPress={handleSaveCoordination}
              loading={submittingCoordination}
              style={{ marginTop: spacing.md }}
            />
          </View>
        </View>
      </Modal>

      {/* Modal 2: Notification Preferences */}
      <Modal
        visible={prefsModalVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setPrefsModalVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.sheetContainer}>
            <View style={styles.sheetHeader}>
              <Text style={styles.sheetTitle}>Notification Preferences</Text>
              <TouchableOpacity onPress={() => setPrefsModalVisible(false)}>
                <X size={20} color={colors.textSecondary} />
              </TouchableOpacity>
            </View>

            <View style={styles.prefRow}>
              <View style={styles.prefTextCol}>
                <Text style={styles.prefTitle}>Pool Updates</Text>
                <Text style={styles.prefSubtitle}>
                  Rider joins, host approvals, and status changes
                </Text>
              </View>
              <Switch
                value={prefs.pool_updates}
                onValueChange={() => handleTogglePref('pool_updates')}
                trackColor={{ false: colors.border, true: colors.info }}
                thumbColor="#FFFFFF"
              />
            </View>

            <View style={styles.prefRow}>
              <View style={styles.prefTextCol}>
                <Text style={styles.prefTitle}>Chat Messages</Text>
                <Text style={styles.prefSubtitle}>Direct group messages in your active pools</Text>
              </View>
              <Switch
                value={prefs.chat_messages}
                onValueChange={() => handleTogglePref('chat_messages')}
                trackColor={{ false: colors.border, true: colors.info }}
                thumbColor="#FFFFFF"
              />
            </View>

            <View style={styles.prefRow}>
              <View style={styles.prefTextCol}>
                <Text style={styles.prefTitle}>Departure Reminders</Text>
                <Text style={styles.prefSubtitle}>Alerts 30 mins before scheduled cab pickup</Text>
              </View>
              <Switch
                value={prefs.departure_reminders}
                onValueChange={() => handleTogglePref('departure_reminders')}
                trackColor={{ false: colors.border, true: colors.info }}
                thumbColor="#FFFFFF"
              />
            </View>

            <View style={styles.prefRow}>
              <View style={styles.prefTextCol}>
                <Text style={styles.prefTitle}>Fare & Payment Updates</Text>
                <Text style={styles.prefSubtitle}>
                  Notices when cab fare is split and marked paid
                </Text>
              </View>
              <Switch
                value={prefs.payment_updates}
                onValueChange={() => handleTogglePref('payment_updates')}
                trackColor={{ false: colors.border, true: colors.info }}
                thumbColor="#FFFFFF"
              />
            </View>

            <View style={styles.prefRow}>
              <View style={styles.prefTextCol}>
                <Text style={styles.prefTitle}>Suggested Pool Nudges</Text>
                <Text style={styles.prefSubtitle}>
                  When a suggested pool forms on a route you ride
                </Text>
              </View>
              <Switch
                value={prefs.nudge_join_suggested}
                onValueChange={() => handleTogglePref('nudge_join_suggested')}
                trackColor={{ false: colors.border, true: colors.info }}
                thumbColor="#FFFFFF"
              />
            </View>

            <View style={styles.prefRow}>
              <View style={styles.prefTextCol}>
                <Text style={styles.prefTitle}>Departure Shift Nudges</Text>
                <Text style={styles.prefSubtitle}>
                  Options to shift departure by 15–30 min for a lower fare
                </Text>
              </View>
              <Switch
                value={prefs.nudge_shift_departure}
                onValueChange={() => handleTogglePref('nudge_shift_departure')}
                trackColor={{ false: colors.border, true: colors.info }}
                thumbColor="#FFFFFF"
              />
            </View>

            <View style={styles.prefRow}>
              <View style={styles.prefTextCol}>
                <Text style={styles.prefTitle}>Open Pool Invites</Text>
                <Text style={styles.prefSubtitle}>
                  Invitations to join compatible open pools
                </Text>
              </View>
              <Switch
                value={prefs.nudge_invite_open}
                onValueChange={() => handleTogglePref('nudge_invite_open')}
                trackColor={{ false: colors.border, true: colors.info }}
                thumbColor="#FFFFFF"
              />
            </View>

            <Text style={[styles.prefSubtitle, { marginTop: spacing.md }]}>
              {aiStrings.quietHoursNote}
            </Text>

            <Text style={[styles.blockedSectionTitle, { marginTop: spacing.md }]}>
              {aiStrings.suppressedRoutesTitle} ({prefs.suppressed_routes.length})
            </Text>
            {prefs.suppressed_routes.length > 0 ? (
              prefs.suppressed_routes.map((sr, idx) => (
                <View key={`${sr.hotspot_id ?? 'any'}-${sr.direction}-${idx}`} style={styles.blockedRow}>
                  <Text style={styles.blockedName}>
                    {sr.label || `${sr.direction} (${sr.hotspot_id ? sr.hotspot_id.slice(0, 8) : 'route'})`}
                  </Text>
                  <TouchableOpacity
                    style={styles.unblockBtn}
                    onPress={() => handleRestoreRoute(sr)}
                    accessibilityRole="button"
                    accessibilityLabel={`Restore ${sr.direction} route`}
                  >
                    <Text style={styles.unblockBtnText}>{aiStrings.restoreRoute}</Text>
                  </TouchableOpacity>
                </View>
              ))
            ) : (
              <Text style={styles.noBlockedText}>{aiStrings.suppressedRoutesEmpty}</Text>
            )}
          </View>
        </View>
      </Modal>

      {/* Modal 3: Safety & Blocked Users */}
      <Modal
        visible={safetyModalVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setSafetyModalVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.sheetContainer}>
            <View style={styles.sheetHeader}>
              <Text style={styles.sheetTitle}>Campus Safety & Trust</Text>
              <TouchableOpacity onPress={() => setSafetyModalVisible(false)}>
                <X size={20} color={colors.textSecondary} />
              </TouchableOpacity>
            </View>

            {/* Campus Security Helpline Card */}
            <Card style={styles.sosCard}>
              <View style={styles.sosRow}>
                <View style={styles.sosIconCircle}>
                  <PhoneCall size={22} color="#FFFFFF" />
                </View>
                <View style={styles.sosDetails}>
                  <Text style={styles.sosTitle}>BMU Security Control Room</Text>
                  <Text style={styles.sosSubtitle}>24/7 Campus Emergency Assistance</Text>
                </View>
              </View>
              <Button
                title="Call Security Hotline (+91 124 267 1000)"
                onPress={handleEmergencyCall}
                variant="secondary"
                style={{ marginTop: spacing.md }}
              />
            </Card>

            <Text style={styles.blockedSectionTitle}>Blocked Users ({blockedUsers.length})</Text>
            {blockedUsers.length > 0 ? (
              blockedUsers.map((b) => (
                <View key={b.id} style={styles.blockedRow}>
                  <Avatar name={b.fullName} avatarUrl={b.avatarUrl} size="sm" />
                  <Text style={styles.blockedName}>{b.fullName}</Text>
                  <TouchableOpacity
                    style={styles.unblockBtn}
                    onPress={() => handleUnblock(b.blockedUserId)}
                  >
                    <Text style={styles.unblockBtnText}>Unblock</Text>
                  </TouchableOpacity>
                </View>
              ))
            ) : (
              <Text style={styles.noBlockedText}>
                You have not blocked any riders. Blocked riders cannot see or join your pools.
              </Text>
            )}
          </View>
        </View>
      </Modal>

      {/* Modal 4: Privacy & Identity Settings */}
      <Modal
        visible={privacyModalVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setPrivacyModalVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={[styles.sheetContainer, { maxHeight: '90%' }]}>
            <View style={styles.sheetHeader}>
              <Text style={styles.sheetTitle}>Privacy & Identity</Text>
              <TouchableOpacity onPress={() => setPrivacyModalVisible(false)}>
                <X size={20} color={colors.textSecondary} />
              </TouchableOpacity>
            </View>

            <ScrollView
              showsVerticalScrollIndicator={false}
              contentContainerStyle={{ paddingBottom: spacing.lg }}
            >
              {/* Identity Preview Card */}
              <Card variant="outlined" style={styles.previewCard}>
                <View style={styles.previewHeader}>
                  <Shield size={14} color={colors.textSecondary} style={{ marginRight: 6 }} />
                  <Text style={styles.previewLabel}>Public Identity Preview</Text>
                </View>
                <View style={styles.previewBody}>
                  <Avatar
                    name={getDisplayName({
                      fullName: profile?.full_name,
                      branch: branchInput,
                      batch: batchInput,
                      privacyMode: privacyModeInput,
                    })}
                    size="md"
                  />
                  <View style={styles.previewTextContainer}>
                    <Text style={styles.previewDisplayName}>
                      {getDisplayName({
                        fullName: profile?.full_name,
                        branch: branchInput,
                        batch: batchInput,
                        privacyMode: privacyModeInput,
                      })}
                    </Text>
                    <Text style={styles.previewSubtext}>
                      {privacyModeInput === 'cohort'
                        ? 'Your legal name is hidden in search feeds and member lists.'
                        : privacyModeInput === 'masked'
                          ? 'Your first name and cohort initial are visible.'
                          : 'Your full legal name is visible to all students.'}
                    </Text>
                  </View>
                </View>
              </Card>

              {/* Mode Selection */}
              <View style={styles.modalField}>
                <Text style={styles.fieldLabel}>Display Mode</Text>
                <SegmentedControl
                  options={[
                    { value: 'cohort', label: 'Cohort Only' },
                    { value: 'masked', label: 'Masked' },
                    { value: 'full', label: 'Full Name' },
                  ]}
                  value={privacyModeInput}
                  onChange={(val) => setPrivacyModeInput(val as PrivacyMode)}
                />
              </View>

              {/* Branch */}
              <View style={styles.modalField}>
                <Text style={styles.fieldLabel}>Branch / Department</Text>
                <View style={styles.chipsRow}>
                  {['CSE', 'ECE', 'ME', 'BBA', 'MBA', 'Law'].map((opt) => (
                    <TouchableOpacity
                      key={opt}
                      onPress={() => setBranchInput(opt)}
                      style={[styles.chip, branchInput === opt && styles.chipSelected]}
                    >
                      <Text
                        style={[styles.chipText, branchInput === opt && styles.chipTextSelected]}
                      >
                        {opt}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>

              {/* Batch */}
              <View style={styles.modalField}>
                <Text style={styles.fieldLabel}>Graduation Batch</Text>
                <View style={styles.chipsRow}>
                  {[2024, 2025, 2026, 2027, 2028].map((yr) => (
                    <TouchableOpacity
                      key={yr}
                      onPress={() => setBatchInput(yr)}
                      style={[styles.chip, batchInput === yr && styles.chipSelected]}
                    >
                      <Text style={[styles.chipText, batchInput === yr && styles.chipTextSelected]}>
                        '{String(yr).slice(-2)}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>

              {/* Phone Privacy Toggle */}
              <Card variant="outlined" style={styles.phonePrivacyCard}>
                <View style={styles.toggleRow}>
                  <View style={styles.toggleTextGroup}>
                    <Text style={styles.toggleTitle}>Share Phone with Confirmed Co-Riders</Text>
                    <Text style={styles.toggleSubtitle}>
                      {sharePhoneInput
                        ? 'Visible to confirmed pool members for urgent calls.'
                        : 'Phone hidden. Coordination takes place strictly via in-app pool chat.'}
                    </Text>
                  </View>
                  <Switch
                    value={sharePhoneInput}
                    onValueChange={setSharePhoneInput}
                    trackColor={{ false: colors.border, true: colors.info }}
                    thumbColor="#FFFFFF"
                  />
                </View>
              </Card>

              {/* Women-only Pool Eligibility Toggle */}
              <Card variant="outlined" style={styles.phonePrivacyCard}>
                <View style={styles.toggleRow}>
                  <View style={styles.toggleTextGroup}>
                    <Text style={styles.toggleTitle}>Eligible for Women-Only Pools</Text>
                    <Text style={styles.toggleSubtitle}>
                      Allows you to request and join women-only cab pools.
                    </Text>
                  </View>
                  <Switch
                    value={womenOnlyEligibleInput}
                    onValueChange={setWomenOnlyEligibleInput}
                    trackColor={{ false: colors.border, true: colors.info }}
                    thumbColor="#FFFFFF"
                  />
                </View>
              </Card>

              {/* UPI Privacy Advice */}
              <View style={styles.privacyAdviceBox}>
                <Shield
                  size={16}
                  color={colors.textSecondary}
                  style={{ marginRight: 8, marginTop: 2 }}
                />
                <Text style={styles.privacyAdviceText}>
                  Financial Privacy: UPI IDs often leak mobile numbers (e.g. 9876543210@paytm).
                  Consider using a bank handle (e.g. name@okhdfcbank) to keep your phone private
                  during settlements.
                </Text>
              </View>

              <Button
                title="Save Privacy Settings"
                onPress={handleSavePrivacy}
                loading={submittingPrivacy}
                style={{ marginTop: spacing.md }}
              />
            </ScrollView>
          </View>
        </View>
      </Modal>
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
    marginBottom: spacing.md,
  },
  title: {
    ...typography.title,
    color: colors.textPrimary,
  },
  profileCard: {
    marginBottom: spacing.xl,
  },
  profileRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  profileDetails: {
    marginLeft: spacing.lg,
    flex: 1,
  },
  profileName: {
    ...typography.heading,
    color: colors.textPrimary,
  },
  profileEmail: {
    ...typography.captionRegular,
    color: colors.textSecondary,
    marginTop: 2,
  },
  statsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: spacing.xs,
  },
  statsText: {
    ...typography.caption,
    color: colors.textSecondary,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  privacyBadgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: spacing.xs,
  },
  privacyBadgeText: {
    ...typography.captionRegular,
    color: colors.textSecondary,
  },
  section: {
    marginBottom: spacing.xl,
  },
  sectionTitle: {
    ...typography.caption,
    color: colors.textSecondary,
    fontWeight: '600',
    textTransform: 'uppercase',
    marginBottom: spacing.sm,
    marginLeft: spacing.xs,
  },
  cardGroup: {
    padding: 0,
    overflow: 'hidden',
  },
  actionsGroup: {
    marginTop: spacing.md,
    marginBottom: spacing.xl,
  },
  actionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.sm,
  },
  actionIcon: {
    marginRight: spacing.md,
  },
  actionText: {
    ...typography.bodyMedium,
    color: colors.textPrimary,
  },
  dangerText: {
    color: colors.error,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: colors.overlay,
    justifyContent: 'flex-end',
  },
  sheetContainer: {
    backgroundColor: colors.background,
    borderTopLeftRadius: radii.lg,
    borderTopRightRadius: radii.lg,
    padding: spacing.lg,
    paddingBottom: spacing['4xl'],
  },
  sheetHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: spacing.xs,
  },
  sheetTitle: {
    ...typography.heading,
    color: colors.textPrimary,
  },
  sheetSubtitle: {
    ...typography.caption,
    color: colors.textSecondary,
    marginBottom: spacing.md,
    lineHeight: 18,
  },
  prefRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  prefTextCol: {
    flex: 1,
    marginRight: spacing.md,
  },
  prefTitle: {
    ...typography.bodyMedium,
    color: colors.textPrimary,
  },
  prefSubtitle: {
    ...typography.caption,
    color: colors.textSecondary,
    marginTop: 2,
  },
  sosCard: {
    backgroundColor: colors.surface,
    marginBottom: spacing.lg,
  },
  sosRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  sosIconCircle: {
    width: 40,
    height: 40,
    borderRadius: radii.full,
    backgroundColor: '#000000',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: spacing.md,
  },
  sosDetails: {
    flex: 1,
  },
  sosTitle: {
    ...typography.bodyMedium,
    fontWeight: '600',
    color: colors.textPrimary,
  },
  sosSubtitle: {
    ...typography.caption,
    color: colors.textSecondary,
  },
  blockedSectionTitle: {
    ...typography.caption,
    fontWeight: '600',
    color: colors.textSecondary,
    textTransform: 'uppercase',
    marginBottom: spacing.sm,
  },
  blockedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  blockedName: {
    ...typography.bodyMedium,
    color: colors.textPrimary,
    flex: 1,
    marginLeft: spacing.sm,
  },
  unblockBtn: {
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.border,
  },
  unblockBtnText: {
    ...typography.caption,
    color: colors.textPrimary,
  },
  noBlockedText: {
    ...typography.caption,
    color: colors.textSecondary,
    marginTop: spacing.xs,
  },
  previewCard: {
    padding: spacing.md,
    marginBottom: spacing.md,
    backgroundColor: colors.surface,
  },
  previewHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: spacing.xs,
  },
  previewLabel: {
    ...typography.caption,
    color: colors.textSecondary,
    fontWeight: '700',
    textTransform: 'uppercase',
  },
  previewBody: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  previewTextContainer: {
    marginLeft: spacing.md,
    flex: 1,
  },
  previewDisplayName: {
    ...typography.bodyMedium,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  previewSubtext: {
    ...typography.captionRegular,
    color: colors.textSecondary,
    marginTop: 2,
  },
  modalField: {
    marginBottom: spacing.md,
  },
  fieldLabel: {
    ...typography.caption,
    color: colors.textSecondary,
    marginBottom: spacing.xs,
    fontWeight: '600',
    textTransform: 'uppercase',
  },
  chipsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
  },
  chip: {
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.md,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  chipSelected: {
    backgroundColor: colors.textPrimary,
    borderColor: colors.textPrimary,
  },
  chipText: {
    ...typography.caption,
    color: colors.textPrimary,
    fontWeight: '600',
  },
  chipTextSelected: {
    color: colors.background,
  },
  phonePrivacyCard: {
    padding: spacing.md,
    marginVertical: spacing.sm,
  },
  toggleRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  toggleTextGroup: {
    flex: 1,
    marginRight: spacing.md,
  },
  toggleTitle: {
    ...typography.bodyMedium,
    fontWeight: '600',
    color: colors.textPrimary,
  },
  toggleSubtitle: {
    ...typography.captionRegular,
    color: colors.textSecondary,
    marginTop: 2,
  },
  privacyAdviceBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    backgroundColor: colors.surface,
    padding: spacing.sm,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.border,
    marginVertical: spacing.sm,
  },
  privacyAdviceText: {
    ...typography.captionRegular,
    color: colors.textSecondary,
    flex: 1,
  },
});
