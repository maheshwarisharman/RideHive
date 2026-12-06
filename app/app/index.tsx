import React, { useEffect, useRef } from 'react';
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { supabase } from '../src/lib/supabase';
import { authService } from '../src/features/auth/authService';
import { useAuthStore } from '../src/features/auth/authStore';
import { useSplashGate } from '../src/features/splash/SplashOverlay';
import { colors } from '../src/theme/tokens';

const NAV_SETTLE_MS = 480;

type Destination = '/(tabs)/home' | '/(auth)/sign-in';

export default function IndexScreen() {
  const router = useRouter();
  const reportReady = useSplashGate();
  const destinationRef = useRef<Destination>('/(auth)/sign-in');

  useEffect(() => {
    let active = true;

    const openApp = async () => {
      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (!active) return;

        if (session) {
          useAuthStore.getState().setSession(session);
          await authService.fetchProfiles(session.user.id);
          if (!active) return;
          destinationRef.current = '/(tabs)/home';
        }
      } catch {
        destinationRef.current = '/(auth)/sign-in';
      }

      if (!active) return;
      router.replace(destinationRef.current);
      // Replace unmounts this screen. The splash lives above the stack, so the
      // timer still has to tell it the next screen has had a moment to settle.
      setTimeout(reportReady, NAV_SETTLE_MS);
    };

    openApp();

    return () => {
      active = false;
    };
  }, [reportReady, router]);

  return <View style={styles.hold} />;
}

const styles = StyleSheet.create({
  hold: {
    flex: 1,
    backgroundColor: colors.pine,
  },
});
