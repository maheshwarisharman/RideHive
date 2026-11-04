import React, { useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  TouchableOpacity,
  Switch,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { User, Phone, CreditCard, Shield, Lock, Eye, GraduationCap } from 'lucide-react-native';
import { Button, TextField, Toast, Avatar, ScreenHeader, Card, SegmentedControl } from '../../src/components/ui';
import { authService } from '../../src/features/auth/authService';
import { useAuthStore } from '../../src/features/auth/authStore';
import {
  onboardingStepOneSchema,
  onboardingStepTwoSchema,
} from '../../src/features/auth/authSchemas';
import { getDisplayName, formatCohort, PrivacyMode } from '../../src/lib/privacy';
import { colors, radii, spacing, typography } from '../../src/theme/tokens';

const BRANCH_OPTIONS = ['CSE', 'ECE', 'ME', 'BBA', 'MBA', 'Law'];
const BATCH_OPTIONS = [2024, 2025, 2026, 2027, 2028];

export default function OnboardingScreen() {
  const router = useRouter();
  const user = useAuthStore((state) => state.user);
  const [step, setStep] = useState<1 | 2>(1);

  // Step 1 state
  const [fullName, setFullName] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [branch, setBranch] = useState<string>('CSE');
  const [batch, setBatch] = useState<number>(2026);
  const [privacyMode, setPrivacyMode] = useState<PrivacyMode>('cohort');

  // Step 2 state
  const [phone, setPhone] = useState('');
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const [sharePhone, setSharePhone] = useState(false);
  const [upiId, setUpiId] = useState('');
  const [upiError, setUpiError] = useState<string | null>(null);

  const [loading, setLoading] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const previewName = getDisplayName({
    fullName,
    branch,
    batch,
    privacyMode,
  });

  const handleStepOneNext = () => {
    setNameError(null);
    const result = onboardingStepOneSchema.safeParse({
      fullName,
      branch,
      batch,
      privacyMode,
    });
    if (!result.success) {
      setNameError(result.error.issues[0]?.message || 'Please enter a valid name.');
      return;
    }
    setStep(2);
  };

  const handleComplete = async () => {
    setPhoneError(null);
    setUpiError(null);
    setToastMessage(null);

    const result = onboardingStepTwoSchema.safeParse({ phone, upiId, sharePhone });
    if (!result.success) {
      for (const issue of result.error.issues) {
        if (issue.path.includes('phone')) setPhoneError(issue.message);
        if (issue.path.includes('upiId')) setUpiError(issue.message);
      }
      return;
    }

    if (!user) {
      setToastMessage('Authentication session not found. Please sign in again.');
      return;
    }

    setLoading(true);
    const { error } = await authService.completeOnboarding(
      user.id,
      fullName,
      null,
      phone || null,
      upiId || null,
      branch,
      batch,
      privacyMode,
      sharePhone
    );
    setLoading(false);

    if (error) {
      setToastMessage(error.message || 'Failed to save profile. Please try again.');
    } else {
      router.replace('/(tabs)/home');
    }
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      <ScreenHeader
        title=""
        showBack={step === 2}
        onBack={() => setStep(1)}
        rightAction={<Text style={styles.stepIndicator}>Step {step} of 2</Text>}
      />

      <KeyboardAvoidingView
        style={styles.container}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          {toastMessage && (
            <Toast message={toastMessage} type="error" style={styles.toast} />
          )}

          {step === 1 ? (
            <View>
              <View style={styles.header}>
                <Text style={styles.title}>Identity & Privacy</Text>
                <Text style={styles.subtitle}>
                  Choose how your name and academic cohort appear to other riders across BMU.
                </Text>
              </View>

              {/* Live Privacy Preview */}
              <Card variant="outlined" style={styles.previewCard}>
                <View style={styles.previewHeader}>
                  <Shield size={14} color={colors.textSecondary} style={{ marginRight: 6 }} />
                  <Text style={styles.previewLabel}>Public Identity Preview</Text>
                </View>
                <View style={styles.previewBody}>
                  <Avatar name={previewName} size="md" />
                  <View style={styles.previewTextContainer}>
                    <Text style={styles.previewDisplayName}>{previewName}</Text>
                    <Text style={styles.previewSubtext}>
                      {privacyMode === 'cohort'
                        ? 'Your legal name is hidden. Searchers see your cohort only.'
                        : privacyMode === 'masked'
                        ? 'Your first name and branch initial are visible.'
                        : 'Your full legal name is visible to all students.'}
                    </Text>
                  </View>
                </View>
              </Card>

              <TextField
                label="Full Name (Legal)"
                placeholder="e.g. Sharman Maheshwari"
                value={fullName}
                onChangeText={(val) => {
                  setFullName(val);
                  if (nameError) setNameError(null);
                }}
                error={nameError || undefined}
                leadingIcon={<User size={18} color={colors.textSecondary} />}
                helperText="Stored securely in your private account"
              />

              {/* Branch Selector */}
              <View style={styles.sectionField}>
                <Text style={styles.fieldLabel}>Branch / Department</Text>
                <View style={styles.chipsRow}>
                  {BRANCH_OPTIONS.map((opt) => (
                    <TouchableOpacity
                      key={opt}
                      onPress={() => setBranch(opt)}
                      style={[styles.chip, branch === opt && styles.chipSelected]}
                    >
                      <Text style={[styles.chipText, branch === opt && styles.chipTextSelected]}>
                        {opt}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>

              {/* Batch Year Selector */}
              <View style={styles.sectionField}>
                <Text style={styles.fieldLabel}>Graduation Batch</Text>
                <View style={styles.chipsRow}>
                  {BATCH_OPTIONS.map((yr) => (
                    <TouchableOpacity
                      key={yr}
                      onPress={() => setBatch(yr)}
                      style={[styles.chip, batch === yr && styles.chipSelected]}
                    >
                      <Text style={[styles.chipText, batch === yr && styles.chipTextSelected]}>
                        '{String(yr).slice(-2)}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>

              {/* Privacy Display Mode Selector */}
              <View style={styles.sectionField}>
                <Text style={styles.fieldLabel}>Privacy Display Mode</Text>
                <SegmentedControl
                  options={[
                    { value: 'cohort', label: 'Cohort Only' },
                    { value: 'masked', label: 'Masked' },
                    { value: 'full', label: 'Full Name' },
                  ]}
                  value={privacyMode}
                  onChange={(val) => setPrivacyMode(val as PrivacyMode)}
                />
              </View>

              <Button
                title="Continue"
                onPress={handleStepOneNext}
                style={styles.actionBtn}
              />
            </View>
          ) : (
            <View>
              <View style={styles.header}>
                <Text style={styles.title}>Contact & Fare details</Text>
                <Text style={styles.subtitle}>
                  Configure private coordination preferences and UPI fare settlements.
                </Text>
              </View>

              <View style={styles.privacyNote}>
                <Shield size={20} color={colors.textPrimary} style={styles.privacyIcon} />
                <Text style={styles.privacyText}>
                  Your contact details are never public. Confirmed pool riders can coordinate via in-app group chat by default.
                </Text>
              </View>

              <TextField
                label="Phone number (Optional)"
                placeholder="9876543210"
                keyboardType="phone-pad"
                value={phone}
                onChangeText={(val) => {
                  setPhone(val);
                  if (phoneError) setPhoneError(null);
                }}
                error={phoneError || undefined}
                leadingIcon={<Phone size={18} color={colors.textSecondary} />}
                helperText="Stored securely in your private profile"
              />

              {/* Phone Visibility Shield Toggle */}
              {phone.length > 0 && (
                <Card variant="outlined" style={styles.phonePrivacyCard}>
                  <View style={styles.toggleRow}>
                    <View style={styles.toggleTextGroup}>
                      <Text style={styles.toggleTitle}>Share Phone with Confirmed Co-Riders</Text>
                      <Text style={styles.toggleSubtitle}>
                        {sharePhone
                          ? 'Phone number visible to confirmed pool riders for urgent calls.'
                          : 'Phone hidden. Coordination takes place exclusively via in-app pool chat.'}
                      </Text>
                    </View>
                    <Switch
                      value={sharePhone}
                      onValueChange={setSharePhone}
                      trackColor={{ false: colors.border, true: colors.textPrimary }}
                      thumbColor={colors.surface}
                    />
                  </View>
                </Card>
              )}

              <TextField
                label="UPI ID (Optional)"
                placeholder="username@okhdfcbank"
                autoCapitalize="none"
                autoCorrect={false}
                value={upiId}
                onChangeText={(val) => {
                  setUpiId(val);
                  if (upiError) setUpiError(null);
                }}
                error={upiError || undefined}
                leadingIcon={<CreditCard size={18} color={colors.textSecondary} />}
                helperText="Privacy Tip: Prefer bank handles (name@oksbi) over phone-based VPAs (98765...@paytm) to protect your number."
              />

              <Button
                title="Complete setup"
                onPress={handleComplete}
                loading={loading}
                style={styles.actionBtn}
              />
            </View>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.background,
  },
  container: {
    flex: 1,
  },
  content: {
    padding: spacing.xl,
    flexGrow: 1,
  },
  stepIndicator: {
    ...typography.caption,
    color: colors.textSecondary,
    fontWeight: '600',
  },
  header: {
    marginTop: spacing.md,
    marginBottom: spacing.lg,
  },
  title: {
    ...typography.display,
    color: colors.textPrimary,
    marginBottom: spacing.xs,
  },
  subtitle: {
    ...typography.body,
    color: colors.textSecondary,
  },
  previewCard: {
    padding: spacing.md,
    marginBottom: spacing.lg,
    backgroundColor: colors.surface,
  },
  previewHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: spacing.sm,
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
  sectionField: {
    marginBottom: spacing.lg,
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
  actionBtn: {
    marginTop: spacing.lg,
  },
  toast: {
    marginBottom: spacing.lg,
  },
  privacyNote: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    backgroundColor: colors.surface,
    padding: spacing.md,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.border,
    marginBottom: spacing.lg,
  },
  privacyIcon: {
    marginRight: spacing.sm,
    marginTop: 2,
  },
  privacyText: {
    ...typography.captionRegular,
    color: colors.textSecondary,
    flex: 1,
  },
  phonePrivacyCard: {
    padding: spacing.md,
    marginBottom: spacing.lg,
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
});
