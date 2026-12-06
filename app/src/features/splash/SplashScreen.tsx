import React, { useEffect, useRef } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import { colors, typography } from '../../theme/tokens';
import { CampusRide, type SplashMotion } from './CampusRide';

export const splashTiming = {
  minVisibleMs: 3600,
  reducedMinVisibleMs: 900,
  exitMs: 480,
} as const;

export function campusGreeting(date: Date) {
  const hour = date.getHours();
  if (hour < 12) return 'GOOD MORNING';
  if (hour < 17) return 'GOOD AFTERNOON';
  return 'GOOD EVENING';
}

function FadeIn({
  delay,
  motion,
  children,
}: {
  delay: number;
  motion: SplashMotion;
  children: React.ReactNode;
}) {
  const progress = useSharedValue(motion === 'reduced' ? 1 : 0);

  useEffect(() => {
    if (motion === 'reduced') {
      progress.value = 1;
      return;
    }
    progress.value = withDelay(
      delay,
      withTiming(1, { duration: 560, easing: Easing.out(Easing.cubic) })
    );
    return () => cancelAnimation(progress);
  }, [delay, motion, progress]);

  const animatedStyle = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{ translateY: (1 - progress.value) * 8 }],
  }));

  return <Animated.View style={animatedStyle}>{children}</Animated.View>;
}

export function SplashScreen({
  exiting = false,
  exitMs = splashTiming.exitMs,
  onExited,
}: {
  exiting?: boolean;
  exitMs?: number;
  onExited?: () => void;
}) {
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const motion: SplashMotion = reduced ? 'reduced' : 'full';
  const presence = useSharedValue(1);
  const onExitedRef = useRef(onExited);
  onExitedRef.current = onExited;

  useEffect(() => {
    if (reduced || Platform.OS === 'web') return;
    const timer = setTimeout(() => {
      const pending = Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      void Promise.resolve(pending).catch(() => undefined);
    }, 420);
    return () => clearTimeout(timer);
  }, [reduced]);

  useEffect(() => {
    if (!exiting) return;
    presence.value = withTiming(0, {
      duration: exitMs,
      easing: Easing.inOut(Easing.cubic),
    });
    const timer = setTimeout(() => onExitedRef.current?.(), exitMs);
    return () => clearTimeout(timer);
  }, [exitMs, exiting, presence]);

  const exitStyle = useAnimatedStyle(() => ({
    opacity: presence.value,
  }));

  return (
    <Animated.View testID="splash-screen" accessibilityViewIsModal style={[styles.root, exitStyle]}>
      <View
        style={[
          styles.safe,
          { paddingTop: insets.top + 28, paddingBottom: Math.max(insets.bottom, 20) },
        ]}
      >
        <FadeIn delay={80} motion={motion}>
          <View style={styles.brand}>
            <Text
              accessibilityRole="header"
              accessibilityLabel="RideHive"
              style={styles.wordmark}
              maxFontSizeMultiplier={1.2}
            >
              Ride
              <Text style={styles.wordmarkAccent}>Hive</Text>
            </Text>
            <Text style={styles.university} maxFontSizeMultiplier={1.2}>
              BML MUNJAL UNIVERSITY
            </Text>
          </View>
        </FadeIn>

        <View style={styles.art}>
          <CampusRide motion={motion} />
        </View>

        <FadeIn delay={700} motion={motion}>
          <Text style={styles.tagline} maxFontSizeMultiplier={1.25}>
            Pool a cab across campus.
          </Text>
        </FadeIn>
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  root: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 20,
    elevation: 20,
    backgroundColor: colors.pine,
  },
  safe: {
    flex: 1,
    paddingHorizontal: 28,
  },
  brand: {
    alignItems: 'center',
  },
  wordmark: {
    fontFamily: typography.display.fontFamily,
    fontSize: 40,
    lineHeight: 46,
    letterSpacing: -1.2,
    color: colors.background,
    textAlign: 'center',
  },
  wordmarkAccent: {
    color: colors.lime,
  },
  university: {
    marginTop: 10,
    fontFamily: typography.caption.fontFamily,
    fontSize: 11,
    letterSpacing: 2.2,
    color: 'rgba(244, 243, 237, 0.55)',
    textAlign: 'center',
  },
  art: {
    flex: 1,
    justifyContent: 'center',
  },
  tagline: {
    marginTop: 18,
    fontFamily: typography.body.fontFamily,
    fontSize: 16,
    lineHeight: 22,
    color: 'rgba(244, 243, 237, 0.78)',
    textAlign: 'center',
  },
});
