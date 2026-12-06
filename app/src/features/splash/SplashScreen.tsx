import React, { useEffect, useRef, useState } from 'react';
import { Platform, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import { colors, typography } from '../../theme/tokens';
import { CampusRide, type SplashMotion } from './CampusRide';

export const splashTiming = {
  minVisibleMs: 2300,
  reducedMinVisibleMs: 640,
  exitMs: 480,
} as const;

const WORD = 'RideHive';

export function campusGreeting(date: Date) {
  const hour = date.getHours();
  if (hour < 12) return 'GOOD MORNING';
  if (hour < 17) return 'GOOD AFTERNOON';
  return 'GOOD EVENING';
}

function Rise({
  delay,
  motion,
  style,
  children,
}: {
  delay: number;
  motion: SplashMotion;
  style?: StyleProp<ViewStyle>;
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
      withTiming(1, { duration: 620, easing: Easing.out(Easing.cubic) })
    );
    return () => cancelAnimation(progress);
  }, [delay, motion, progress]);

  const animatedStyle = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{ translateY: (1 - progress.value) * 14 }],
  }));

  return <Animated.View style={[style, animatedStyle]}>{children}</Animated.View>;
}

function Letter({
  char,
  index,
  motion,
}: {
  char: string;
  index: number;
  motion: SplashMotion;
}) {
  const opacity = useSharedValue(motion === 'reduced' ? 1 : 0);

  useEffect(() => {
    if (motion === 'reduced') {
      opacity.value = 1;
      return;
    }
    opacity.value = withDelay(
      980 + index * 42,
      withTiming(1, { duration: 360, easing: Easing.out(Easing.cubic) })
    );
    return () => cancelAnimation(opacity);
  }, [index, motion, opacity]);

  const animatedStyle = useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [{ translateY: (1 - opacity.value) * 12 }],
  }));

  return (
    <Animated.View style={animatedStyle}>
      <Text
        accessible={false}
        importantForAccessibility="no"
        style={[styles.letter, index >= 4 && styles.letterAccent]}
      >
        {char}
      </Text>
    </Animated.View>
  );
}

function DriftOrb({
  motion,
  distance,
  style,
}: {
  motion: SplashMotion;
  distance: number;
  style: StyleProp<ViewStyle>;
}) {
  const reveal = useSharedValue(motion === 'reduced' ? 1 : 0);
  const drift = useSharedValue(0);

  useEffect(() => {
    if (motion === 'reduced') {
      reveal.value = 1;
      return;
    }
    reveal.value = withTiming(1, { duration: 900, easing: Easing.out(Easing.cubic) });
    drift.value = withDelay(
      240,
      withRepeat(withTiming(1, { duration: 5200, easing: Easing.inOut(Easing.ease) }), -1, true)
    );
    return () => {
      cancelAnimation(reveal);
      cancelAnimation(drift);
    };
  }, [drift, motion, reveal]);

  const animatedStyle = useAnimatedStyle(() => ({
    opacity: reveal.value,
    transform: [{ translateY: (drift.value - 0.5) * distance }],
  }));

  return <Animated.View pointerEvents="none" style={[style, animatedStyle]} />;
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
  const [greeting] = useState(() => campusGreeting(new Date()));
  const presence = useSharedValue(1);
  const onExitedRef = useRef(onExited);
  onExitedRef.current = onExited;

  useEffect(() => {
    if (reduced || Platform.OS === 'web') return;
    const timer = setTimeout(() => {
      const pending = Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      void Promise.resolve(pending).catch(() => undefined);
    }, 620);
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
    transform: [{ scale: 1 + (1 - presence.value) * 0.028 }],
  }));

  return (
    <Animated.View
      testID="splash-screen"
      accessibilityViewIsModal
      style={[styles.root, exitStyle]}
    >
      <DriftOrb motion={motion} distance={18} style={styles.orbPaper} />
      <DriftOrb motion={motion} distance={-16} style={styles.orbLime} />
      <DriftOrb motion={motion} distance={10} style={styles.spark} />

      <View
        style={[
          styles.safe,
          { paddingTop: insets.top + 12, paddingBottom: Math.max(insets.bottom, 16) },
        ]}
      >
        <View style={styles.stage}>
          <Rise delay={160} motion={motion}>
            <Text style={styles.greeting} maxFontSizeMultiplier={1.2}>
              {greeting}
            </Text>
          </Rise>
          <CampusRide motion={motion} />
          <View
            accessible
            accessibilityRole="header"
            accessibilityLabel="RideHive"
            style={styles.wordmark}
          >
            {WORD.split('').map((char, index) => (
              <Letter key={`${char}-${index}`} char={char} index={index} motion={motion} />
            ))}
          </View>
          <Rise delay={900} motion={motion}>
            <Text style={styles.tagline} maxFontSizeMultiplier={1.25}>
              Pool a cab across campus.
            </Text>
          </Rise>
        </View>

        <Rise delay={1040} motion={motion} style={styles.footer}>
          <View style={styles.universityRow}>
            <View style={styles.tick} />
            <Text style={styles.university} maxFontSizeMultiplier={1.2}>
              BML MUNJAL UNIVERSITY
            </Text>
          </View>
        </Rise>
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
    overflow: 'hidden',
  },
  safe: {
    flex: 1,
  },
  stage: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 28,
  },
  footer: {
    paddingHorizontal: 28,
  },
  greeting: {
    fontFamily: typography.heading.fontFamily,
    fontSize: 13,
    letterSpacing: 3,
    color: colors.lime,
    marginBottom: 18,
  },
  wordmark: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    marginTop: 6,
    paddingRight: 2,
  },
  letter: {
    fontFamily: typography.display.fontFamily,
    fontSize: 48,
    lineHeight: 52,
    letterSpacing: -1.5,
    color: colors.background,
    includeFontPadding: false,
  },
  letterAccent: {
    color: colors.lime,
  },
  tagline: {
    marginTop: 16,
    fontFamily: typography.body.fontFamily,
    fontSize: 16,
    lineHeight: 22,
    color: 'rgba(244, 243, 237, 0.74)',
    textAlign: 'center',
  },
  universityRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  tick: {
    width: 7,
    height: 7,
    borderRadius: 2,
    backgroundColor: colors.lime,
    marginRight: 8,
  },
  university: {
    fontFamily: typography.caption.fontFamily,
    fontSize: 11,
    letterSpacing: 2.1,
    color: 'rgba(244, 243, 237, 0.5)',
  },
  orbPaper: {
    position: 'absolute',
    width: 300,
    height: 300,
    borderRadius: 150,
    backgroundColor: 'rgba(244, 243, 237, 0.06)',
    top: -120,
    right: -90,
  },
  orbLime: {
    position: 'absolute',
    width: 240,
    height: 240,
    borderRadius: 120,
    backgroundColor: 'rgba(216, 243, 106, 0.12)',
    bottom: -30,
    left: -110,
  },
  spark: {
    position: 'absolute',
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.lime,
    top: '15%',
    left: 32,
  },
});
