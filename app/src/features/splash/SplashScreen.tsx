import React, { useEffect, useRef, useState } from 'react';
import { Platform, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  interpolateColor,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import { colors, typography } from '../../theme/tokens';
import { HiveMark, type SplashMotion } from './HiveMark';

export const splashTiming = {
  minVisibleMs: 2300,
  reducedMinVisibleMs: 640,
  exitMs: 480,
} as const;

const WORD = 'RideHive';
const STOPS = ['Hostel', 'Main Gate', 'Gurugram'] as const;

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

function SignatureTrack({ motion }: { motion: SplashMotion }) {
  const line = useSharedValue(motion === 'reduced' ? 1 : 0);
  const bead = useSharedValue(motion === 'reduced' ? 1 : 0);
  const beadOn = useSharedValue(motion === 'reduced' ? 1 : 0);
  const trackWidth = useSharedValue(180);

  useEffect(() => {
    if (motion === 'reduced') {
      line.value = 1;
      bead.value = 1;
      beadOn.value = 1;
      return;
    }

    line.value = withDelay(1240, withTiming(1, { duration: 480, easing: Easing.out(Easing.cubic) }));
    beadOn.value = withDelay(1720, withTiming(1, { duration: 160 }));
    bead.value = withDelay(
      1760,
      withRepeat(withTiming(1, { duration: 1280, easing: Easing.inOut(Easing.quad) }), -1, true)
    );

    return () => {
      cancelAnimation(line);
      cancelAnimation(bead);
      cancelAnimation(beadOn);
    };
  }, [bead, beadOn, line, motion]);

  const fillStyle = useAnimatedStyle(() => ({
    width: `${line.value * 100}%`,
  }));

  const beadStyle = useAnimatedStyle(() => ({
    opacity: beadOn.value,
    transform: [{ translateX: bead.value * trackWidth.value }],
  }));

  return (
    <View
      style={styles.signature}
      onLayout={(event) => {
        trackWidth.value = event.nativeEvent.layout.width;
      }}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <View style={styles.signatureRail} />
      <Animated.View style={[styles.signatureFill, fillStyle]} />
      <Animated.View style={[styles.signatureBead, beadStyle]}>
        <View style={styles.signatureCore} />
      </Animated.View>
    </View>
  );
}

function RouteStop({
  label,
  delay,
  motion,
}: {
  label: string;
  delay: number;
  motion: SplashMotion;
}) {
  const lit = useSharedValue(motion === 'reduced' ? 1 : 0);

  useEffect(() => {
    if (motion === 'reduced') {
      lit.value = 1;
      return;
    }
    lit.value = withDelay(delay, withSpring(1, { damping: 10, stiffness: 200, mass: 0.55 }));
    return () => cancelAnimation(lit);
  }, [delay, lit, motion]);

  const dotStyle = useAnimatedStyle(() => ({
    opacity: 0.55 + lit.value * 0.45,
    transform: [{ scale: 0.72 + lit.value * 0.28 }],
    backgroundColor: interpolateColor(lit.value, [0, 1], [colors.pine, colors.lime]),
    borderColor: interpolateColor(lit.value, [0, 1], ['rgba(244, 243, 237, 0.55)', colors.lime]),
  }));

  return (
    <View style={styles.stop}>
      <Animated.View style={[styles.dot, dotStyle]} />
      <Text style={styles.stopLabel} maxFontSizeMultiplier={1.2} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

function CampusRoute({ motion }: { motion: SplashMotion }) {
  const line = useSharedValue(motion === 'reduced' ? 1 : 0);

  useEffect(() => {
    if (motion === 'reduced') {
      line.value = 1;
      return;
    }
    line.value = withDelay(1560, withTiming(1, { duration: 520, easing: Easing.out(Easing.cubic) }));
    return () => cancelAnimation(line);
  }, [line, motion]);

  const fillStyle = useAnimatedStyle(() => ({
    width: `${line.value * 100}%`,
  }));

  return (
    <View style={styles.route}>
      <View style={styles.routeTrack}>
        <Animated.View style={[styles.routeFill, fillStyle]} />
      </View>
      {STOPS.map((label, index) => (
        <RouteStop key={label} label={label} delay={1620 + index * 160} motion={motion} />
      ))}
    </View>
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
          <HiveMark motion={motion} />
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
          <SignatureTrack motion={motion} />
          <Rise delay={1460} motion={motion}>
            <Text style={styles.tagline} maxFontSizeMultiplier={1.25}>
              Pool a cab across campus.
            </Text>
          </Rise>
        </View>

        <Rise delay={1180} motion={motion} style={styles.footer}>
          <CampusRoute motion={motion} />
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
  signature: {
    width: 180,
    height: 18,
    marginTop: 12,
    justifyContent: 'center',
  },
  signatureRail: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 8,
    height: 2,
    borderRadius: 1,
    backgroundColor: 'rgba(244, 243, 237, 0.18)',
  },
  signatureFill: {
    position: 'absolute',
    left: 0,
    top: 8,
    height: 2,
    borderRadius: 1,
    backgroundColor: colors.lime,
  },
  signatureBead: {
    position: 'absolute',
    left: -8,
    top: 1,
    width: 16,
    height: 16,
    borderRadius: 8,
    backgroundColor: colors.background,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#081614',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.28,
    shadowRadius: 3,
    elevation: 3,
  },
  signatureCore: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.pine,
  },
  route: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginBottom: 22,
  },
  routeTrack: {
    position: 'absolute',
    top: 5,
    left: '16.5%',
    right: '16.5%',
    height: 2,
    borderRadius: 1,
    backgroundColor: 'rgba(244, 243, 237, 0.16)',
    overflow: 'hidden',
  },
  routeFill: {
    height: 2,
    backgroundColor: colors.lime,
  },
  stop: {
    flex: 1,
    alignItems: 'center',
  },
  dot: {
    width: 12,
    height: 12,
    borderRadius: 6,
    borderWidth: 1.5,
  },
  stopLabel: {
    marginTop: 8,
    fontFamily: typography.caption.fontFamily,
    fontSize: 12,
    lineHeight: 16,
    color: 'rgba(244, 243, 237, 0.78)',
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
