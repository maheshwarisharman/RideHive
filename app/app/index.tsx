import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet, ActivityIndicator } from 'react-native';
import { useRouter } from 'expo-router';
import { supabase } from '../src/lib/supabase';
import { authService } from '../src/features/auth/authService';
import { useAuthStore } from '../src/features/auth/authStore';
import { colors, typography, spacing } from '../src/theme/tokens';

export default function IndexScreen() {
  const router = useRouter();
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    let active = true;

    const routeFromSession = async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!active) return;

      if (session) {
        useAuthStore.getState().setSession(session);
        await authService.fetchProfiles(session.user.id);
        if (!active) return;
        router.replace('/(tabs)/home');
      } else {
        router.replace('/(auth)/sign-in');
      }

      if (active) setChecking(false);
    };

    routeFromSession().catch(() => {
      if (!active) return;
      router.replace('/(auth)/sign-in');
      setChecking(false);
    });

    return () => {
      active = false;
    };
  }, [router]);

  return (
    <View style={styles.container}>
      <Text style={styles.title}>RideHive</Text>
      <Text style={styles.subtitle}>BML Munjal University Campus Pooling</Text>
      {checking && <ActivityIndicator size="small" color={colors.primaryAction} style={styles.loader} />}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
    justifyContent: 'center',
    alignItems: 'center',
    padding: spacing.xl,
  },
  title: {
    ...typography.display,
    color: colors.textPrimary,
    marginBottom: spacing.xs,
  },
  subtitle: {
    ...typography.caption,
    color: colors.textSecondary,
  },
  loader: {
    marginTop: spacing.xl,
  },
});
